/**
 * 京准通自动化平台 - 后端API代理服务
 * 
 * 功能：
 * 1. 静态文件服务（前端页面）
 * 2. 京准通营销API代理转发
 * 3. JOS签名生成（MD5）
 * 4. API连接状态检测
 * 
 * 京准通API文档：https://opendoc.jd.com/ads_api/jzt/
 * API入驻入口：https://jzt.jd.com/api/index
 */

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const url = require('url');
const os = require('os');
const zlib = require('zlib');

const PORT = process.env.PORT || 8765;
const JD_API_URL = 'https://api.jd.com/routerjson';

// SKU 货号映射持久化文件（避免 localStorage 5MB 限制）
// 多账号隔离（2026-09-02）：账号专属文件 data/sku_product_map.<accountId>.json；
// scopeId 为空（单账号/旧格式）→ 全局默认文件（向后兼容）；账号专属文件缺失 → 读取时回退全局文件（迁移，不改写）。
const PRODUCT_MAP_FILE = path.join(__dirname, 'data', 'sku_product_map.json');
const PRODUCT_MAP_META_FILE = path.join(__dirname, 'data', 'sku_product_map_meta.json');
const PRODUCT_MAP_CATCODE_FILE = path.join(__dirname, 'data', 'sku_product_catcode_map.json');
function ensureDataDir() {
  const dir = path.join(__dirname, 'data');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
/** 账号维度映射文件路径：scopeId 为空(undefined/null/'') → 全局默认文件；否则 → 账号专属文件 */
function mapFilePaths(scopeId) {
  const base = path.join(__dirname, 'data');
  const suf = scopeId ? '.' + scopeId : '';
  return {
    map: path.join(base, 'sku_product_map' + suf + '.json'),
    meta: path.join(base, 'sku_product_map_meta' + suf + '.json'),
    cat: path.join(base, 'sku_product_catcode_map' + suf + '.json')
  };
}
/** 当前账号 id（多账号模式）；单账号/未配置 → null（使用全局文件） */
function currentAccountId(cfg) {
  try {
    const c = cfg || loadConfig();
    if (c && c.accounts && typeof c.accounts === 'object' && c.current && c.accounts[c.current]) return String(c.current);
  } catch (e) { /* ignore */ }
  return null;
}
function currentAccountName(cfg) {
  try {
    const c = cfg || loadConfig();
    const id = currentAccountId(c);
    if (id && c.accounts && c.accounts[id]) return c.accounts[id].name || id;
    return c.pin || '默认账号';
  } catch (e) { return '默认账号'; }
}
function readProductMap(scopeId) {
  ensureDataDir();
  const p = mapFilePaths(scopeId);
  const g = mapFilePaths(null);
  const readOne = (fp, fb) => { try { return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : fb; } catch (e) { return fb; } };
  // 账号专属文件存在 → 读专属；否则回退全局文件（旧数据迁移；读取不回写，待该账号首次上传/保存后固化到专属文件）
  const useScoped = !scopeId || fs.existsSync(p.map) || fs.existsSync(p.meta) || fs.existsSync(p.cat);
  const a = useScoped ? p : g;
  try {
    return {
      map: JSON.parse(readOne(a.map, '{}')),
      meta: JSON.parse(readOne(a.meta, '{}')),
      catCodeMap: JSON.parse(readOne(a.cat, '{}')),
      _scoped: !!scopeId
    };
  } catch (e) { return { map: {}, meta: {}, catCodeMap: {}, _scoped: !!scopeId }; }
}
function writeProductMap(map, meta, catCodeMap, scopeId) {
  ensureDataDir();
  const p = mapFilePaths(scopeId);
  const tmp = (s) => s + '.tmp.' + process.pid;
  fs.writeFileSync(tmp(p.map), JSON.stringify(map || {}), 'utf8');
  fs.writeFileSync(tmp(p.meta), JSON.stringify(meta || {}), 'utf8');
  if (catCodeMap !== undefined) fs.writeFileSync(tmp(p.cat), JSON.stringify(catCodeMap || {}), 'utf8');
  fs.renameSync(tmp(p.map), p.map);
  fs.renameSync(tmp(p.meta), p.meta);
  if (catCodeMap !== undefined) fs.renameSync(tmp(p.cat), p.cat);
}

// 选「明细 sheet」：京东后台导出的工作簿常把透视表放在第一个 sheet。
// 判据是表头里同时存在 SKU 类列和货号类列；都不满足时退回行数最多的那个 sheet。
function pickDataSheet(wb, xlsx) {
  const cands = [];
  for (const name of wb.SheetNames) {
    let rows;
    try {
      rows = xlsx.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: false })
        .filter(r => r.some(c => String(c).trim() !== ''));
    } catch (e) { continue; }
    if (!rows.length) continue;
    const head = (rows[0] || []).map(c => String(c).trim());
    const hasSku = head.some(h => /sku|商品编码|商品编号|货品id|京东商品/i.test(h));
    const hasHh = head.some(h => /货号|款号|货品编号/.test(h));
    cands.push({ name: name, rows: rows, ok: hasSku && hasHh });
  }
  if (!cands.length) return null;
  const ok = cands.filter(c => c.ok).sort((a, b) => b.rows.length - a.rows.length);
  if (ok.length) return ok[0];
  return cands.sort((a, b) => b.rows.length - a.rows.length)[0];
}

// MIME types
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.ico': 'image/x-icon'
};

// ================== 工具函数 ==================

/** 获取北京时间戳（京东API要求东八区时间，格式 yyyy-MM-dd HH:mm:ss） */
function getBeijingTimestamp() {
  const d = new Date();
  const offset = 8 * 60 * 60 * 1000; // 东八区偏移
  const beijing = new Date(d.getTime() + offset);
  return beijing.toISOString().replace('T', ' ').substring(0, 19);
}

/** MD5签名 */
function md5(str) {
  return crypto.createHash('md5').update(str, 'utf8').digest('hex').toUpperCase();
}

/** 京准通JOS签名算法 */
function josSign(params, appSecret) {
  // 1. 过滤 sign、空值、file 类型参数
  const keys = Object.keys(params)
    .filter(k => k !== 'sign' && params[k] !== '' && params[k] !== null && params[k] !== undefined)
    .sort();
  // 2. 拼接：appSecret + key1value1 + key2value2 + ... + appSecret
  let signStr = appSecret;
  for (const k of keys) {
    signStr += k + String(params[k]);
  }
  signStr += appSecret;
  // 3. MD5并转大写
  return md5(signStr);
}

/**
 * 统一 JSON 响应（2026-12-12）。
 * 原来 133 处路由各写一遍 writeHead(200,...)+res.end(JSON.stringify(...))，
 * 这里收敛成单一出口；语义与原来完全一致（200 + application/json + JSON 序列化）。
 * 注意：只用于标准 200 JSON 响应；带自定义状态码/额外 header 的路由保持原写法。
 */
function sendJson(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data));
}

/** 读取请求body（2026-12-15 加大小上限，默认 32MB，可用 BODY_LIMIT_BYTES 覆盖） */
const BODY_LIMIT_BYTES = Number(process.env.BODY_LIMIT_BYTES) || 32 * 1024 * 1024;
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let bytes = 0;
    let aborted = false;
    req.on('data', chunk => {
      if (aborted) return;
      bytes += chunk.length;
      if (bytes > BODY_LIMIT_BYTES) {
        aborted = true;
        try {
          const r = req._jztRes;
          if (r && !r.headersSent) {
            r.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
            r.end(JSON.stringify({ success: false, message: '请求体过大（上限 ' + (BODY_LIMIT_BYTES >= 1048576 ? Math.round(BODY_LIMIT_BYTES / 1048576) + 'MB' : BODY_LIMIT_BYTES + ' 字节') + '）' }));
          }
        } catch (e) {}
        try { req.destroy(); } catch (e) {}
        reject(new Error('请求体超过上限 ' + BODY_LIMIT_BYTES + ' 字节'));
        return;
      }
      body += chunk;
    });
    req.on('end', () => { if (!aborted) resolve(body); });
    req.on('error', reject);
  });
}

// ================== 关键词/人群/SKU 日报分析（data-processing skill 落地） ==================
// 原则：不改原始数据；清洗结果写入新目录；只陈述数据事实，不生成业务结论。
const DAILY_ANALYSIS_DIR = path.join(__dirname, 'data', 'daily_analysis');
const DAILY_ANALYSIS_TIME = process.env.DAILY_ANALYSIS_TIME || '09:00';
let _dailyAnalysisLastRun = '';

function ensureDailyAnalysisDir(date) {
  const dir = path.join(DAILY_ANALYSIS_DIR, date);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function daNum(v) {
  if (v == null || v === '') return 0;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}
function daStr(v) { return v == null ? '' : String(v).trim(); }
function daMoney(v) { return '¥' + daNum(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function daInt(v) { return daNum(v).toLocaleString('zh-CN'); }
function daPct(v) { return (daNum(v) * 100).toFixed(1) + '%'; }
function daCsvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function daWriteCsv(file, headers, rows) {
  const lines = [headers.join(',')];
  for (const r of rows) lines.push(headers.map(h => daCsvCell(r[h])).join(','));
  fs.writeFileSync(file, '\ufeff' + lines.join('\r\n'), 'utf8');
}
function daMdCell(v) { return String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }
function daMdTable(headers, rows) {
  if (!rows || !rows.length) return '_无数据_';
  const head = '| ' + headers.join(' | ') + ' |';
  const sep = '| ' + headers.map(() => '---').join(' | ') + ' |';
  const body = rows.map(r => '| ' + r.map(daMdCell).join(' | ') + ' |').join('\n');
  return head + '\n' + sep + '\n' + body;
}

/** 清洗 + 去重：去除空行/无效行，ROI 能由 GMV/花费重算时统一重算 */
function daNormalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const stats = { keywordInvalid: 0, crowdInvalid: 0, skuInvalid: 0, keywordDup: 0, crowdDup: 0, skuDup: 0 };
  function dedupeWithCount(arr, keyFn) {
    const seen = new Set(); const out = []; let dup = 0;
    for (const x of arr) { const k = keyFn(x); if (seen.has(k)) { dup++; continue; } seen.add(k); out.push(x); }
    return { out, dup };
  }

  const kwRaw = [];
  for (const x of (Array.isArray(src.keywords) ? src.keywords : [])) {
    if (!x) { stats.keywordInvalid++; continue; }
    const item = {
      campaignId: daStr(x.campaignId), planName: daStr(x.planName), scene: daStr(x.scene), product: daStr(x.product),
      word: daStr(x.word), unitName: daStr(x.unitName), source: daStr(x.source),
      bid: daNum(x.bid), mobileBid: daNum(x.mobileBid),
      cost: daNum(x.cost), gmv: daNum(x.gmv), click: daNum(x.click), impressions: daNum(x.impressions),
      cart: daNum(x.cart), orders: daNum(x.orders), roi: daNum(x.roi)
    };
    if (!item.word && !item.cost && !item.click && !item.impressions) { stats.keywordInvalid++; continue; }
    if (item.cost > 0 && item.gmv > 0) item.roi = +(item.gmv / item.cost).toFixed(2);
    kwRaw.push(item);
  }
  let r = dedupeWithCount(kwRaw, x => x.campaignId + '|' + x.unitName + '|' + x.word);
  stats.keywordDup = r.dup;
  const keywords = r.out;

  const crRaw = [];
  for (const x of (Array.isArray(src.crowds) ? src.crowds : [])) {
    if (!x) { stats.crowdInvalid++; continue; }
    const item = {
      campaignId: daStr(x.campaignId), planName: daStr(x.planName), scene: daStr(x.scene), product: daStr(x.product),
      name: daStr(x.name), unitName: daStr(x.unitName), source: daStr(x.source),
      premium: daNum(x.premium), cost: daNum(x.cost), gmv: daNum(x.gmv), roi: daNum(x.roi),
      click: daNum(x.click), impressions: daNum(x.impressions), cart: daNum(x.cart)
    };
    if (!item.name && !item.cost && !item.click && !item.impressions) { stats.crowdInvalid++; continue; }
    // 人群接口只给 ROI，不单独给 GMV：按 ROI×花费反推，仅用于报表汇总展示
    if (!item.gmv && item.roi > 0 && item.cost > 0) item.gmv = +(item.roi * item.cost).toFixed(2);
    if (item.cost > 0 && item.gmv > 0) item.roi = +(item.gmv / item.cost).toFixed(2);
    crRaw.push(item);
  }
  r = dedupeWithCount(crRaw, x => x.campaignId + '|' + x.unitName + '|' + x.name);
  stats.crowdDup = r.dup;
  const crowds = r.out;

  const skRaw = [];
  for (const x of (Array.isArray(src.skus) ? src.skus : [])) {
    if (!x) { stats.skuInvalid++; continue; }
    const item = {
      campaignId: daStr(x.campaignId), planName: daStr(x.planName), scene: daStr(x.scene), product: daStr(x.product),
      skuId: daStr(x.skuId), name: daStr(x.name), source: daStr(x.source),
      cost: daNum(x.cost), gmv: daNum(x.gmv), roi: daNum(x.roi),
      click: daNum(x.click), impressions: daNum(x.impressions), cart: daNum(x.cart)
    };
    if (!item.skuId && !item.name) { stats.skuInvalid++; continue; }
    if (item.cost > 0 && item.gmv > 0) item.roi = +(item.gmv / item.cost).toFixed(2);
    skRaw.push(item);
  }
  r = dedupeWithCount(skRaw, x => x.campaignId + '|' + x.skuId + '|' + x.source);
  stats.skuDup = r.dup;
  const skus = r.out;

  return { keywords, crowds, skus, stats };
}

function daSummary(rows) {
  rows = Array.isArray(rows) ? rows : [];
  const totalCost = rows.reduce((s, x) => s + x.cost, 0);
  const totalGmv = rows.reduce((s, x) => s + x.gmv, 0);
  const totalClick = rows.reduce((s, x) => s + x.click, 0);
  const totalImp = rows.reduce((s, x) => s + x.impressions, 0);
  const totalCart = rows.reduce((s, x) => s + x.cart, 0);
  const costRows = rows.filter(x => x.cost > 0);
  const zeroRows = rows.filter(x => x.cost > 0 && !(x.gmv > 0) && !(x.roi > 0));
  const bucket = { high: [], ok: [], low: [], zero: [] };
  for (const x of costRows) {
    const r = x.roi || 0;
    if (r >= 3) bucket.high.push(x);
    else if (r >= 1) bucket.ok.push(x);
    else if (r > 0) bucket.low.push(x);
    else bucket.zero.push(x);
  }
  return {
    totalCost, totalGmv, totalClick, totalImp, totalCart,
    count: rows.length, costCount: costRows.length, zeroCount: zeroRows.length,
    roi: totalCost > 0 ? totalGmv / totalCost : 0,
    zeroCost: zeroRows.reduce((s, x) => s + x.cost, 0),
    bucket
  };
}
function daTopByCost(rows, n) {
  return (rows || []).filter(x => x.cost > 0).sort((a, b) => b.cost - a.cost).slice(0, n || 10);
}
function daZeroRows(rows, n) {
  return (rows || []).filter(x => x.cost > 0 && !(x.gmv > 0) && !(x.roi > 0)).sort((a, b) => b.cost - a.cost).slice(0, n || 10);
}
function daBucketRows(s) {
  return [
    ['高效（ROI≥3）', s.bucket.high],
    ['达标（1≤ROI<3）', s.bucket.ok],
    ['偏低（0<ROI<1）', s.bucket.low],
    ['零转化（ROI=0）', s.bucket.zero]
  ].map(([label, arr]) => {
    const c = arr.reduce((a, x) => a + x.cost, 0);
    return [label, arr.length, daMoney(c), s.totalCost > 0 ? daPct(c / s.totalCost) : '0.0%'];
  });
}

/** 生成 Markdown 简报 */
function daBuildMarkdown(date, norm, meta) {
  const m = meta || {};
  const account = daStr(m.account) || currentAccountName();
  const range = m.range && m.range.start ? (daStr(m.range.start) + ' ~ ' + daStr(m.range.end || m.range.start)) : date;
  const caliber = daStr(m.caliber) || '30天/点击/成交订单';
  const generatedAt = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });

  const kwS = daSummary(norm.keywords);
  const crS = daSummary(norm.crowds);
  const skS = daSummary(norm.skus);

  const kwTop = daTopByCost(norm.keywords, 10);
  const crTop = daTopByCost(norm.crowds, 10);
  const skTop = daTopByCost(norm.skus, 10);
  const kwZero = daZeroRows(norm.keywords, 10);
  const crZero = daZeroRows(norm.crowds, 10);
  const skZero = daZeroRows(norm.skus, 10);

  const kwTopCost = kwTop.reduce((a, x) => a + x.cost, 0);
  const crTopCost = crTop.reduce((a, x) => a + x.cost, 0);
  const skTopCost = skTop.reduce((a, x) => a + x.cost, 0);
  const kwFocus = kwS.totalCost > 0 ? kwTopCost / kwS.totalCost : 0;
  const crFocus = crS.totalCost > 0 ? crTopCost / crS.totalCost : 0;
  const skFocus = skS.totalCost > 0 ? skTopCost / skS.totalCost : 0;

  // 数据质量：计划名/单元名缺失统计
  const kwMissUnit = norm.keywords.filter(x => !x.unitName).length;
  const crMissUnit = norm.crowds.filter(x => !x.unitName).length;
  const kwMissPlan = norm.keywords.filter(x => !x.planName).length;
  const crMissPlan = norm.crowds.filter(x => !x.planName).length;
  const skMissPlan = norm.skus.filter(x => !x.planName).length;

  const lines = [];
  lines.push('# 京东广告日报分析 · ' + date);
  lines.push('');
  lines.push('> 账号：' + account + ' ｜ 数据范围：' + range + ' ｜ 口径：' + caliber);
  lines.push('> 生成时间：' + generatedAt + ' ｜ 数据源：看板已同步 realKC（关键词/人群/SKU）');
  lines.push('');
  lines.push('> 说明：关键词、人群、SKU 是同一批广告花费的不同归因维度，**各维度花费不可直接相加**；本简报按维度分别汇总。');
  lines.push('');

  lines.push('## 一、核心指标');
  lines.push('');
  lines.push(daMdTable(['维度', '记录数', '有花费数', '花费', 'GMV', 'ROI', '点击', '加购'], [
    ['关键词', daInt(kwS.count), daInt(kwS.costCount), daMoney(kwS.totalCost), daMoney(kwS.totalGmv), kwS.roi.toFixed(2), daInt(kwS.totalClick), daInt(kwS.totalCart)],
    ['人群', daInt(crS.count), daInt(crS.costCount), daMoney(crS.totalCost), daMoney(crS.totalGmv) + '*', crS.roi.toFixed(2), daInt(crS.totalClick), daInt(crS.totalCart)],
    ['SKU', daInt(skS.count), daInt(skS.costCount), daMoney(skS.totalCost), daMoney(skS.totalGmv), skS.roi.toFixed(2), daInt(skS.totalClick), daInt(skS.totalCart)]
  ]));
  lines.push('');
  lines.push('> \\* 人群 GMV 由「ROI × 花费」反推（人群接口只返回 ROI），仅用于汇总展示。');
  lines.push('');

  lines.push('## 二、关键词分析');
  lines.push('');
  lines.push('### 2.1 概览');
  lines.push('');
  lines.push('- 关键词记录 **' + daInt(kwS.count) + '** 个，其中有花费 **' + daInt(kwS.costCount) + '** 个；零转化（花费>0 且 GMV=0）**' + daInt(kwS.zeroCount) + '** 个，占花费 **' + (kwS.totalCost > 0 ? daPct(kwS.zeroCost / kwS.totalCost) : '0.0%') + '**。');
  lines.push('- 整体 ROI **' + kwS.roi.toFixed(2) + '**，点击 **' + daInt(kwS.totalClick) + '**，加购 **' + daInt(kwS.totalCart) + '**。');
  lines.push('- 花费集中度：花费 Top10 关键词占关键词总花费 **' + daPct(kwFocus) + '**。');
  lines.push('');
  lines.push('### 2.2 花费 Top 10');
  lines.push('');
  lines.push(daMdTable(['#', '关键词', '计划', '单元', '花费', 'GMV', 'ROI', '点击', '加购'],
    kwTop.map((x, i) => [i + 1, x.word, x.planName, x.unitName, daMoney(x.cost), daMoney(x.gmv), (x.roi || 0).toFixed(2), daInt(x.click), daInt(x.cart)])));
  lines.push('');
  lines.push('### 2.3 零转化高花费 Top 10');
  lines.push('');
  lines.push(daMdTable(['#', '关键词', '计划', '花费', '点击', '加购'],
    kwZero.map((x, i) => [i + 1, x.word, x.planName, daMoney(x.cost), daInt(x.click), daInt(x.cart)])));
  lines.push('');
  lines.push('### 2.4 ROI 分层');
  lines.push('');
  lines.push(daMdTable(['分层', '数量', '花费', '花费占比'], daBucketRows(kwS)));
  lines.push('');

  lines.push('## 三、人群分析');
  lines.push('');
  lines.push('### 3.1 概览');
  lines.push('');
  lines.push('- 人群记录 **' + daInt(crS.count) + '** 个，其中有花费 **' + daInt(crS.costCount) + '** 个；零转化 **' + daInt(crS.zeroCount) + '** 个，占花费 **' + (crS.totalCost > 0 ? daPct(crS.zeroCost / crS.totalCost) : '0.0%') + '**。');
  lines.push('- 整体 ROI **' + crS.roi.toFixed(2) + '**，点击 **' + daInt(crS.totalClick) + '**，加购 **' + daInt(crS.totalCart) + '**。');
  lines.push('- 花费集中度：花费 Top10 人群占人群总花费 **' + daPct(crFocus) + '**。');
  lines.push('');
  lines.push('### 3.2 花费 Top 10');
  lines.push('');
  lines.push(daMdTable(['#', '人群', '计划', '单元', '溢价%', '花费', 'ROI', '点击', '加购'],
    crTop.map((x, i) => [i + 1, x.name, x.planName, x.unitName, (x.premium || 0).toFixed(0), daMoney(x.cost), (x.roi || 0).toFixed(2), daInt(x.click), daInt(x.cart)])));
  lines.push('');
  lines.push('### 3.3 零转化高花费 Top 10');
  lines.push('');
  lines.push(daMdTable(['#', '人群', '计划', '溢价%', '花费', '点击', '加购'],
    crZero.map((x, i) => [i + 1, x.name, x.planName, (x.premium || 0).toFixed(0), daMoney(x.cost), daInt(x.click), daInt(x.cart)])));
  lines.push('');
  lines.push('### 3.4 ROI 分层');
  lines.push('');
  lines.push(daMdTable(['分层', '数量', '花费', '花费占比'], daBucketRows(crS)));
  lines.push('');

  lines.push('## 四、SKU 分析');
  lines.push('');
  lines.push('### 4.1 概览');
  lines.push('');
  lines.push('- SKU 记录 **' + daInt(skS.count) + '** 个，其中有花费 **' + daInt(skS.costCount) + '** 个；零转化 **' + daInt(skS.zeroCount) + '** 个，占花费 **' + (skS.totalCost > 0 ? daPct(skS.zeroCost / skS.totalCost) : '0.0%') + '**。');
  lines.push('- 整体 ROI **' + skS.roi.toFixed(2) + '**，点击 **' + daInt(skS.totalClick) + '**，加购 **' + daInt(skS.totalCart) + '**。');
  lines.push('- 花费集中度：花费 Top10 SKU 占 SKU 总花费 **' + daPct(skFocus) + '**。');
  lines.push('');
  lines.push('### 4.2 花费 Top 10');
  lines.push('');
  lines.push(daMdTable(['#', 'SKU', '商品名', '计划', '花费', 'GMV', 'ROI', '点击', '加购'],
    skTop.map((x, i) => [i + 1, x.skuId, x.name, x.planName, daMoney(x.cost), daMoney(x.gmv), (x.roi || 0).toFixed(2), daInt(x.click), daInt(x.cart)])));
  lines.push('');
  lines.push('### 4.3 零转化高花费 Top 10');
  lines.push('');
  lines.push(daMdTable(['#', 'SKU', '商品名', '计划', '花费', '点击', '加购'],
    skZero.map((x, i) => [i + 1, x.skuId, x.name, x.planName, daMoney(x.cost), daInt(x.click), daInt(x.cart)])));
  lines.push('');
  lines.push('### 4.4 ROI 分层');
  lines.push('');
  lines.push(daMdTable(['分层', '数量', '花费', '花费占比'], daBucketRows(skS)));
  lines.push('');

  lines.push('## 五、数据观察（仅陈述数据事实）');
  lines.push('');
  lines.push('| 观察项 | 关键词 | 人群 | SKU |');
  lines.push('| --- | --- | --- | --- |');
  lines.push('| 零转化数量 | ' + daInt(kwS.zeroCount) + ' | ' + daInt(crS.zeroCount) + ' | ' + daInt(skS.zeroCount) + ' |');
  lines.push('| 零转化花费 | ' + daMoney(kwS.zeroCost) + ' | ' + daMoney(crS.zeroCost) + ' | ' + daMoney(skS.zeroCost) + ' |');
  lines.push('| 低 ROI（<1）数量 | ' + daInt(kwS.bucket.low.length + kwS.bucket.zero.length) + ' | ' + daInt(crS.bucket.low.length + crS.bucket.zero.length) + ' | ' + daInt(skS.bucket.low.length + skS.bucket.zero.length) + ' |');
  lines.push('| Top10 花费集中度 | ' + daPct(kwFocus) + ' | ' + daPct(crFocus) + ' | ' + daPct(skFocus) + ' |');
  lines.push('');

  lines.push('## 六、数据质量');
  lines.push('');
  lines.push('- 去重：关键词 ' + daInt(norm.stats.keywordDup) + ' 行、人群 ' + daInt(norm.stats.crowdDup) + ' 行、SKU ' + daInt(norm.stats.skuDup) + ' 行。');
  lines.push('- 无效/空行剔除：关键词 ' + daInt(norm.stats.keywordInvalid) + ' 行、人群 ' + daInt(norm.stats.crowdInvalid) + ' 行、SKU ' + daInt(norm.stats.skuInvalid) + ' 行。');
  lines.push('- 字段缺失：关键词未关联计划 ' + daInt(kwMissPlan) + ' 行/未关联单元 ' + daInt(kwMissUnit) + ' 行；人群未关联计划 ' + daInt(crMissPlan) + ' 行/未关联单元 ' + daInt(crMissUnit) + ' 行；SKU 未关联计划 ' + daInt(skMissPlan) + ' 行。');
  lines.push('');
  lines.push('---');
  lines.push('_由「关键词/人群/SKU 日报分析」自动化生成（data-processing 流程：清洗 → 去重 → 聚合 → Markdown 简报）。_');
  lines.push('');

  return lines.join('\n');
}

/** 生成日报：写入 Markdown + 三份 CSV + snapshot.json */
function generateDailyAnalysis(date, payload) {
  ensureDataDir();
  const day = daStr(date) || yesterdayBeijing();
  const dir = ensureDailyAnalysisDir(day);
  const norm = daNormalize((payload && payload.rows) || payload || {});
  const md = daBuildMarkdown(day, norm, payload || {});

  const mdPath = path.join(dir, 'daily_report.md');
  fs.writeFileSync(mdPath, md, 'utf8');
  daWriteCsv(path.join(dir, 'keyword_daily.csv'),
    ['campaignId', 'planName', 'scene', 'product', 'unitName', 'word', 'bid', 'mobileBid', 'cost', 'gmv', 'roi', 'click', 'impressions', 'cart', 'orders'],
    norm.keywords);
  daWriteCsv(path.join(dir, 'crowd_daily.csv'),
    ['campaignId', 'planName', 'scene', 'product', 'unitName', 'name', 'premium', 'cost', 'gmv', 'roi', 'click', 'impressions', 'cart'],
    norm.crowds);
  daWriteCsv(path.join(dir, 'sku_daily.csv'),
    ['campaignId', 'planName', 'scene', 'product', 'skuId', 'name', 'source', 'cost', 'gmv', 'roi', 'click', 'impressions', 'cart'],
    norm.skus);
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    date: day,
    generatedAt: new Date().toISOString(),
    account: (payload && payload.account) || currentAccountName(),
    range: (payload && payload.range) || null,
    rows: norm
  }, null, 2), 'utf8');
  // 便捷入口：最新一期
  try {
    fs.mkdirSync(DAILY_ANALYSIS_DIR, { recursive: true });
    fs.writeFileSync(path.join(DAILY_ANALYSIS_DIR, 'latest.md'), md, 'utf8');
  } catch (e) {}

  return {
    date: day,
    dir,
    mdPath,
    url: '/data/daily_analysis/' + day + '/daily_report.md',
    counts: { keyword: norm.keywords.length, crowd: norm.crowds.length, sku: norm.skus.length },
    stats: norm.stats,
    md
  };
}

/** 保存原始快照（供每日定时任务生成） */
function saveDailySnapshot(date, payload) {
  ensureDataDir();
  const day = daStr(date) || yesterdayBeijing();
  const dir = ensureDailyAnalysisDir(day);
  const norm = daNormalize((payload && payload.rows) || payload || {});
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({
    date: day,
    savedAt: new Date().toISOString(),
    account: (payload && payload.account) || currentAccountName(),
    range: (payload && payload.range) || null,
    rows: norm
  }, null, 2), 'utf8');
  return { date: day, file, counts: { keyword: norm.keywords.length, crowd: norm.crowds.length, sku: norm.skus.length } };
}


/** HTTPS请求（带超时，防止京准通API无响应时永久挂起） */
function httpsRequest(url, options, postData) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const timeoutMs = options.timeout || 30000; // 默认30秒
    const opts = {
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: options.method || 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        ...options.headers
      }
    };
    let finished = false;
    const req = https.request(opts, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve({ status: res.statusCode, headers: res.headers, body: data });
      });
    });
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      req.destroy(new Error(`请求超时(${timeoutMs}ms): ${opts.method} ${u.hostname}${u.pathname}`));
    }, timeoutMs);
    req.on('error', err => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(err);
    });
    if (postData) req.write(postData);
    req.end();
  });
}

// ================== 京准通API代理 ==================

/** 调用京准通API */
async function callJztAPI(method, params, apiConfig) {
  const { appKey, appSecret, accessToken } = apiConfig;

  // JOS标准：业务参数封装到 360buy_param_json
  const requestParams = {
    method: method,
    app_key: appKey,
    access_token: accessToken,
    timestamp: getBeijingTimestamp(),
    v: '2.0',
    format: 'json',
    sign_method: 'md5',
    '360buy_param_json': JSON.stringify(params || {})
  };

  // 生成签名
  requestParams.sign = josSign(requestParams, appSecret);

  // 构建请求体 (URL编码)
  const body = Object.entries(requestParams)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const res = await httpsRequest(JD_API_URL, { method: 'POST' }, body);
  return JSON.parse(res.body);
}

// ================== Access Token 主动刷新 ==================
// 京东 access_token 有有效期，refresh_token 用于续期。server 已存储 refreshToken，
// 但此前没有任何刷新逻辑；此处补充：调用失败识别为 token 过期时自动续期并重试，
// 并提供 /api/refresh-token 端点供前端手动触发。
function isTokenExpired(result) {
  const er = result && result.error_response;
  if (!er) return false;
  const txt = JSON.stringify(er);
  return /access_token/i.test(txt) && /(expired|invalid|过期|失效|auth|unauthorized)/i.test(txt);
}

async function refreshAccessToken(config) {
  if (!config.refreshToken || !config.appKey || !config.appSecret) {
    return { success: false, message: '缺少 refreshToken 或应用凭证，无法自动续期，请重新 OAuth 授权' };
  }
  try {
    const u = `https://open-oauth.jd.com/oauth2/refresh_token?app_key=${config.appKey}&app_secret=${config.appSecret}&grant_type=refresh_token&refresh_token=${encodeURIComponent(config.refreshToken)}`;
    const resp = await httpsRequest(u, { method: 'GET' });
    const data = JSON.parse(resp.body);
    if (data.access_token) {
      config.accessToken = data.access_token;
      if (data.refresh_token) config.refreshToken = data.refresh_token;
      if (data.expires_in) config.expiresIn = data.expires_in;
      config.tokenUpdatedAt = Date.now();
      persistTokens(config, { accessToken: data.access_token, refreshToken: data.refresh_token }); // 持久化新 token（兼容多账号）
      return { success: true, accessToken: data.access_token };
    }
    return { success: false, message: data.error_description || data.msg || '刷新失败' };
  } catch (e) {
    return { success: false, message: '刷新请求失败: ' + e.message };
  }
}

// ================== API配置存储 ==================
const CONFIG_FILE = path.join(__dirname, 'api_config.json');

// 2026-12-15：按 mtime+size 缓存原始文本，避免每次调用都读盘；每次仍 JSON.parse 返回独立对象（防止调用方改缓存）。
let _cfgCache = { mtimeMs: 0, size: 0, raw: '' };
function loadConfig() {
  try {
    const st = fs.statSync(CONFIG_FILE);
    if (_cfgCache.mtimeMs !== st.mtimeMs || _cfgCache.size !== st.size) {
      _cfgCache = { mtimeMs: st.mtimeMs, size: st.size, raw: fs.readFileSync(CONFIG_FILE, 'utf8') };
    }
    return JSON.parse(_cfgCache.raw);
  } catch (e) { /* ignore */ }
  return {
    appKey: '', appSecret: '', accessToken: '', refreshToken: '', pin: ''
  };
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
}

// 多账号支持：若存在 accounts（对象）+ current，则解析出当前账号凭证作为运行时配置，
// 同时保持顶层字段为当前账号镜像（向后兼容 /api/call 等直接读顶层的逻辑）。
function resolveConfig() {
  try {
    const c = loadConfig();
    if (c.accounts && typeof c.accounts === 'object' && c.current && c.accounts[c.current]) {
      const a = c.accounts[c.current];
      const merged = Object.assign({}, c);
      merged.appKey = a.appKey || c.appKey || '';
      merged.appSecret = a.appSecret || c.appSecret || '';
      merged.accessToken = a.accessToken || c.accessToken || '';
      merged.refreshToken = a.refreshToken || c.refreshToken || '';
      merged.pin = a.pin || c.pin || '';
      merged.jxt = a.jxt || c.jxt || null;
      merged._accountId = c.current;
      merged._accountName = a.name || c.current;
      return merged;
    }
    const fb = Object.assign({}, c);
    fb._accountId = null;
    fb._accountName = c.pin || '默认账号';
    return fb;
  } catch (e) {
    return loadConfig();
  }
}

// 将新 token 写回配置：多账号模式下同步 accounts[current] 与顶层镜像，单账号模式写顶层。
function persistTokens(config, { accessToken, refreshToken }) {
  try {
    const c = loadConfig();
    if (config._accountId && c.accounts && c.accounts[config._accountId]) {
      const a = c.accounts[config._accountId];
      a.accessToken = accessToken;
      if (refreshToken) a.refreshToken = refreshToken;
      c.accessToken = accessToken;
      if (refreshToken) c.refreshToken = refreshToken;
    } else {
      c.accessToken = accessToken;
      if (refreshToken) c.refreshToken = refreshToken;
    }
    saveConfig(c);
  } catch (e) { /* ignore */ }
}

// ================== 审计日志 ==================
// 记录「上传导入 / AI诊断 / 写入京准通」三类动作，供后台核查。
// 2026-12-15：写入由「每次全量读改写 ai_audit_log.json(272KB)」改为 JSONL 单行追加（ai_audit_log.jsonl），
// 读取 /api/audit 时合并旧文件历史条目；超过 2MB 自动截断保留最近 1000 行。
const AUDIT_FILE = path.join(__dirname, 'ai_audit_log.json');     // 旧格式（JSON 数组）——仅读取兼容，不再写入
const AUDIT_JSONL = path.join(__dirname, 'ai_audit_log.jsonl');   // 新格式：每行一条 JSON
const AUDIT_MAX = 1000;
let _auditWrites = 0;

function appendAudit(type, detail) {
  try {
    const entry = Object.assign({ ts: new Date().toISOString(), type }, detail);
    // 截断过长内容，避免日志文件膨胀
    if (typeof entry.content === 'string' && entry.content.length > 4000) {
      entry.content = entry.content.slice(0, 4000) + '…[截断]';
    }
    fs.appendFileSync(AUDIT_JSONL, JSON.stringify(entry) + '\n', 'utf8');
    // 每 200 次写入检查一次体积，超过 2MB 时保留最近 1000 行重写
    if (++_auditWrites % 200 === 0) {
      try {
        const st = fs.statSync(AUDIT_JSONL);
        if (st.size > 2 * 1024 * 1024) {
          const lines = fs.readFileSync(AUDIT_JSONL, 'utf8').split('\n').filter(Boolean);
          fs.writeFileSync(AUDIT_JSONL, lines.slice(-AUDIT_MAX).join('\n') + '\n', 'utf8');
        }
      } catch (e) {}
    }
  } catch (e) { /* 审计失败不影响主流程 */ }
}

/** 读取审计：旧 JSON 数组（历史）+ JSONL（新）合并，返回按时间顺序的数组 */
function readAuditEntries(limit) {
  let arr = [];
  try {
    if (fs.existsSync(AUDIT_FILE)) {
      const old = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8'));
      if (Array.isArray(old)) arr = old;
    }
  } catch (e) { arr = []; }
  try {
    if (fs.existsSync(AUDIT_JSONL)) {
      const lines = fs.readFileSync(AUDIT_JSONL, 'utf8').split('\n');
      const tail = (limit > 0 && lines.length > limit + 1) ? lines.slice(-(limit + 1)) : lines;
      for (const ln of tail) {
        if (!ln) continue;
        try { arr.push(JSON.parse(ln)); } catch (e) {}
      }
    }
  } catch (e) {}
  return arr;
}

// ================== HTTP服务器 ==================


// ================== 企业微信自建应用 + 新品SKU日消耗（2026-09-04 新增） ==================
const WECOM_CFG_FILE = path.join(__dirname, 'wecom_config.json');
const WECOM_PUSH_LOG = path.join(__dirname, 'data', 'sku_newproduct_push_log.json');
const WECOM_API = 'https://qyapi.weixin.qq.com/cgi-bin/';
let wecomTokenCache = null;            // { token, expireAt }
let newskuDailyPushedDate = '';        // 进程内去重（同一天只推一次）
function loadWecomCfg() {
  try {
    if (fs.existsSync(WECOM_CFG_FILE)) return JSON.parse(fs.readFileSync(WECOM_CFG_FILE, 'utf8'));
  } catch (e) {}
  return { corpId: '', agentId: '', secret: '', toUser: '', enabled: false, dailyPushTime: '10:10' };
}
function saveWecomCfg(cfg) {
  fs.writeFileSync(WECOM_CFG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}
function maskMid(s) {
  if (!s) return '';
  const t = String(s); if (t.length <= 6) return t.slice(0, 2) + '****';
  return t.slice(0, 3) + '****' + t.slice(-3);
}
// 企微 access_token（缓存 ~2h）
async function wecomGetToken() {
  const wc = loadWecomCfg();
  if (!wc.corpId || !wc.secret) return { ok: false, message: '企微未配置 corpId/secret' };
  if (wecomTokenCache && wecomTokenCache.token && wecomTokenCache.expireAt > Date.now() + 60000) {
    return { ok: true, token: wecomTokenCache.token };
  }
  try {
    const u = WECOM_API + 'gettoken?corpid=' + encodeURIComponent(wc.corpId) + '&corpsecret=' + encodeURIComponent(wc.secret);
    const resp = await httpsRequest(u, { method: 'GET' });
    const d = JSON.parse(resp.body);
    if (d.errcode === 0 && d.access_token) {
      wecomTokenCache = { token: d.access_token, expireAt: Date.now() + ((d.expires_in || 7200) - 120) * 1000 };
      return { ok: true, token: d.access_token };
    }
    return { ok: false, message: d.errmsg || ('errcode=' + d.errcode) };
  } catch (e) { return { ok: false, message: '企微token请求失败: ' + e.message }; }
}
// 发送自建应用文本消息（到指定成员）
async function wecomSendText(content) {  const wc = loadWecomCfg();
  if (!wc.enabled || !wc.corpId || !wc.secret || !wc.agentId || !wc.toUser) {
    return { ok: false, sent: false, message: '企业微信未配置（wecom_config.json 需填 corpId/agentId/secret/toUser 且 enabled=true）' };
  }
  let tk = await wecomGetToken();
  if (!tk.ok) return { ok: false, sent: false, message: tk.message };
  const body = JSON.stringify({
    touser: wc.toUser, msgtype: 'text', agentid: Number(wc.agentId) || 0,
    text: { content: String(content).slice(0, 1900) }
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await httpsRequest(WECOM_API + 'message/send?access_token=' + tk.token, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, body);
      const d = JSON.parse(resp.body);
      if (d.errcode === 0) return { ok: true, sent: true, errcode: 0, errmsg: 'ok' };
      if (d.errcode === 40014 && attempt === 0) { wecomTokenCache = null; tk = await wecomGetToken(); if (tk.ok) continue; }
      return { ok: false, sent: false, errcode: d.errcode, errmsg: d.errmsg || ('errcode=' + d.errcode) };
    } catch (e) { return { ok: false, sent: false, message: '企微发送异常: ' + e.message }; }
  }
  return { ok: false, sent: false, message: '企微发送失败（重试后）' };
}
// ===== 企微文档·智能表格 Webhook 写入（2026-09-04 新增；channel=smartsheet 时使用） =====
// 列名别名表（归一化=去空白/下划线/中划线后小写）
const SS_COL_ALIAS = {
  date: ['日期', '日期2', 'date', 'day'],
  account: ['账号', 'account', 'acc', '店铺'],
  type: ['类型', 'type', '类别'],
  newlist: ['新品名单', '名单数', 'newlist', '新品总数'],
  active: ['当日推广sku', '推广sku数', '命中sku', '有推广sku', 'active', 'sku数'],
  totalSpent: ['当日总消耗金额', '当日总消耗', '总消耗', '全店消耗', '全店总消耗'],
  spent: ['近30天上架商品每天消耗金额', '总花费', '花费', '新品消耗金额', '消耗', 'spent', 'cost', '金额'],
  gmv: ['成交额', 'gmv', '成交金额', '销售额'],
  roi: ['roi', '投产比', '回报率'],
  imp: ['展现', '曝光', 'imp', 'impressions'],
  click: ['点击', 'click', '点击量'],
  cart: ['加购', '加购数', 'cart', '购物车'],
  orders: ['成交笔数', '成交笔', '订单数', '笔数', 'orders', 'ordercnt'],
  sku: ['sku', 'sku id', 'sku_id', '商品id', '商品编号'],
  skuname: ['sku名称', '商品名称', '名称', 'skuname', 'name', '商品']
};
function _normCol(s) { return String(s).trim().toLowerCase().replace(/[\s_\-]+/g, ''); }
function ssColId(fieldMap, key) {
  const aliases = (SS_COL_ALIAS[key] || [key]).map(_normCol);
  for (const cname of Object.keys(fieldMap || {})) {
    const t = _normCol(cname);
    if (aliases.indexOf(t) >= 0) return fieldMap[cname];
  }
  return null;
}
// digest → 待写行：汇总 1 行 + （表里存在 SKU 列时）Top 明细若干行
function digestToSsRows(d) {
  const wc = loadWecomCfg();
  const fm = wc.smartsheetFieldMap || {};
  const ftypes = wc.smartsheetFieldTypes || {};
  const rows = [];
  // 店铺列单选枚举值：配置 store 优先，否则按账号推断（default=品牌店POP / acc_mtfid7y1=自营）
  const storeVal = (wc.store || '').trim() || (d.accountId === 'acc_mtfid7y1' ? '自营' : 'POP');
  // 按字段类型包装 cell 值（单选→[{text}]，复选框→bool，其余原样）
  const pack = (fid, val) => {
    const ftyp = ftypes[fid];
    if (ftyp === 'single_select') return [{ text: String(val) }];
    if (ftyp === 'checkbox') return !!val;
    return val;
  };
  const mk = (set) => {
    const v = {};
    const pf = (cname, val) => {
      const fid = ssColId(fm, cname);
      if (fid && val != null && val !== '') v[fid] = pack(fid, val);
    };
    pf('date', d.date);
    pf('account', storeVal);
    pf('type', set.type);
    pf('newlist', d.newListCount != null ? d.newListCount : 0);
    pf('active', d.activeSkuCount != null ? d.activeSkuCount : 0);
    pf('spent', set.spent);
    pf('totalSpent', set.totalSpent);
    pf('gmv', set.gmv);
    pf('roi', set.roi);
    pf('imp', set.imp);
    pf('click', set.click);
    pf('cart', set.cart);
    pf('orders', set.orders);
    return v;
  };
  const t = d.totals || {};
  const sumRow = mk({ type: '汇总', spent: t.spent != null ? t.spent : 0, totalSpent: d.allSpent != null ? d.allSpent : 0, gmv: t.gmv != null ? t.gmv : 0, roi: t.roi != null ? t.roi : 0, imp: t.imp != null ? t.imp : 0, click: t.click != null ? t.click : 0, cart: t.cart != null ? t.cart : 0, orders: t.orderCnt != null ? t.orderCnt : 0 });
  if (Object.keys(sumRow).length) rows.push({ values: sumRow });
  if (ssColId(fm, 'sku') && Array.isArray(d.top) && d.top.length) {
    d.top.forEach(it => {
      const v2 = {};
      const pf2 = (cname, val) => {
        const fid = ssColId(fm, cname);
        if (fid && val != null && val !== '') v2[fid] = pack(fid, val);
      };
      pf2('date', d.date); pf2('account', storeVal); pf2('type', '明细');
      pf2('sku', String(it.skuId));
      pf2('skuname', (it.name || ('SKU ' + it.skuId)).slice(0, 60));
      pf2('spent', it.spent); pf2('gmv', it.gmv); pf2('roi', it.roi);
      if (Object.keys(v2).length) rows.push({ values: v2 });
    });
  }
  return rows;
}
async function wecomPushSmartsheet(rows) {
  const wc = loadWecomCfg();
  const webhook = (wc.smartsheetWebhook || '').trim();
  if (!wc.enabled || !webhook) {
    return { ok: false, sent: false, message: '智能表格 webhook 未配置（wecom_config.json 需填 smartsheetWebhook 且 enabled=true）' };
  }
  if (!rows || !rows.length) {
    return { ok: false, sent: false, message: '字段映射为空：请在智能表格「接收外部数据→示例数据」复制字段ID，填入 wecom_config.json 的 smartsheetFieldMap' };
  }
  try {
    const body = JSON.stringify({ add_records: rows });
    const resp = await httpsRequest(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' } }, body);
    const d = JSON.parse(resp.body || '{}');
    if (d.errcode === 0) return { ok: true, sent: true, errcode: 0, errmsg: 'ok', rows: rows.length };
    return { ok: false, sent: false, errcode: d.errcode != null ? d.errcode : -1, errmsg: d.errmsg || JSON.stringify(d).slice(0, 300), rows: rows.length };
  } catch (e) { return { ok: false, sent: false, message: '智能表格写入异常: ' + e.message }; }
}
function appendPushLog(entry) {
  try {
    let arr = [];
    if (fs.existsSync(WECOM_PUSH_LOG)) { try { arr = JSON.parse(fs.readFileSync(WECOM_PUSH_LOG, 'utf8')); } catch (e) { arr = []; } }
    if (!Array.isArray(arr)) arr = [];
    arr.push(entry);
    if (arr.length > 500) arr = arr.slice(-500);
    fs.writeFileSync(WECOM_PUSH_LOG, JSON.stringify(arr, null, 1), 'utf8');
  } catch (e) {}
}
function beijingNow() {
  const s = new Date().toLocaleString('en-US', { timeZone: 'Asia/Shanghai' });
  return new Date(s);
}
function beijingDateStr(d) {
  const p = n => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function yesterdayBeijing() {
  const d = beijingNow(); d.setDate(d.getDate() - 1); return beijingDateStr(d);
}
// 指定账号解析（accountId 为空=当前账号），字段口径与 resolveConfig 保持一致
function resolveAccountCfg(accountId) {
  try {
    const c = loadConfig();
    const pick = accountId || (c.current && c.accounts && c.accounts[c.current] ? c.current : null);
    if (pick && c.accounts && c.accounts[pick]) {
      const a = c.accounts[pick];
      const m = Object.assign({}, c);
      m.appKey = a.appKey || c.appKey || '';
      m.appSecret = a.appSecret || c.appSecret || '';
      m.accessToken = a.accessToken || c.accessToken || '';
      m.refreshToken = a.refreshToken || c.refreshToken || '';
      m.pin = a.pin || c.pin || '';
      m.jxt = a.jxt || c.jxt || null;
      m._accountId = pick;
      m._accountName = a.name || pick;
      return m;
    }
    return resolveConfig();
  } catch (e) { return resolveConfig(); }
}
// 统一 JOS 响应解包 → { ok, rows }（与前端 syncSkuOnly 相同判定：先解 xxx_responce 再取 returnType/data）
function jztUnwrap(result) {
  const rt = (result && result.data) ? result.data : result;
  let inner = rt;
  if (rt && typeof rt === 'object') {
    const k = Object.keys(rt).find(key => /_responce$/.test(key));
    if (k) inner = (rt[k] && (rt[k].returnType || rt[k].data || rt[k])) || rt[k] || rt;
  }
  const code = inner && (inner.code != null ? String(inner.code) : null);
  const ok = !!(inner && (inner.success === true || (code === '1' && inner.success !== false)));
  const dd = inner && inner.data;
  const rows = ok ? (dd && Array.isArray(dd.datas) ? dd.datas : (Array.isArray(dd) ? dd : [])) : [];
  return { ok, rows, inner };
}
async function jztCall(cfg, method, params) {
  let result = await callJztAPI(method, params, cfg);
  if (isTokenExpired(result) && cfg.refreshToken) {
    const rf = await refreshAccessToken(cfg);
    if (rf.success) result = await callJztAPI(method, params, cfg);
  }
  return result;
}
// 分页拉全。平台约束（opendoc「数据报表」3.4 / 3.5）：
//   ① 深分页 page*pageSize > 10000 会被平台直接拦截 —— 是请求失败，不是返回空数组，
//      原来的 `if(!w.ok) break` 会把它当成"数据拉完了"，静默截断在 1 万行且不报错；
//   ② 无稳定排序字段时分页结果可能重复/漏行。已实测 sortField+sortType / orderBy+orderType /
//      sortName+sortDir / orderField+orderDir / sortColumn+sortOrder 五种写法均被服务端静默忽略
//      （asc/desc 首行完全相同），即「无法显式指定排序」→ 只能靠主键去重兜住重复行。
// 因此这里改为：按 1 万行硬上限算最大页数、按主键去重、任何截断或失败都打日志。
const JZT_DEEP_PAGE_LIMIT = 10000;
// 主键可为字符串（单键）或数组（复合键）。选错的后果：单键去重会把同一实体的多条明细
// 合成一行 —— 静默丢数，且不报错。
// ⚠️ skuDelivery.query 的行粒度是 SKU × 广告 × 单元 × 匹配ID × 匹配类型（2026-12-07 实测：
//    1000 行内复合键 0 重复、二元(sku,ad)也唯一），返回里根本没有 skuId 字段
//    （真实字段名是 productDeliveryTriggerSkuId），原配置 'skuId' 取不到值 → 去重从未生效，
//    一旦有人按 'skuId' 补上字段就会把多个广告位并成一行。故改为复合键。
// ⚠️ searchWord.query 同理按 搜索词 × 广告 × 单元 去重（无 keywordId 字段）。
const JZT_ID_KEY_BY_METHOD = {
  'campaign.query': 'campaignId',
  'group.query': 'groupId',
  'ad.query': 'adId',
  'sku.query': 'skuId',
  'skuDelivery.query': ['productDeliveryTriggerSkuId', 'adId', 'groupId', 'productDeliveryMatchingId', 'productDeliveryMatchingType'],
  'searchWord.query': ['searchTerm', 'adId', 'groupId'],
  'keyword.query.v2': 'keywordId',
  'keyword.query': 'keywordId'
};
// 复合主键拼接：任一字段缺失返回 null → 该行跳过去重（宁可留下重复，也不要误合并两条不同明细）
function jztRowKey(keyFields, row) {
  const vals = keyFields.map(f => row[f]);
  if (!vals.every(v => v !== undefined && v !== null && v !== '')) return null;
  return vals.join('|');
}
async function jztFetchAllPages(cfg, method, params, pageSize) {
  const ps = Math.max(1, Math.min(Number(pageSize) || 500, 1000));
  const maxPages = Math.max(1, Math.floor(JZT_DEEP_PAGE_LIMIT / ps));
  const suffix = Object.keys(JZT_ID_KEY_BY_METHOD).find(k => String(method).endsWith(k));
  const idSpec = suffix ? JZT_ID_KEY_BY_METHOD[suffix] : null;
  const keyFields = idSpec ? (Array.isArray(idSpec) ? idSpec : [idSpec]) : null;
  // 复合键不可行时（字段名对不上真实返回），单独打一次日志，避免「配了去重但从未生效」这种哑坑
  let keyWarned = false;
  // isDaily=true 时同一主键会按天重复出现，不能去重
  const seen = (keyFields && !(params && params.isDaily === true)) ? new Set() : null;
  const rows = [];
  let dup = 0;
  for (let page = 1; page <= maxPages; page++) {
    const rt = await jztCall(cfg, method, Object.assign({}, params, { page: page, pageSize: ps }));
    const w = jztUnwrap(rt);
    if (!w.ok) {
      const msg = (w.inner && (w.inner.msg || w.inner.code)) || '';
      console.warn('[jztFetchAllPages] ' + method + ' 第 ' + page + ' 页失败 ' + msg + '，已取 ' + rows.length + ' 行，结果不完整');
      break;
    }
    if (!w.rows.length) break;
    for (const r of w.rows) {
      if (seen) {
        const k = jztRowKey(keyFields, r);
        if (k === null) {
          if (!keyWarned) {
            keyWarned = true;
            console.warn('[jztFetchAllPages] ' + method + ' 去重主键 ' + keyFields.join('+') + ' 在返回行里取不到值，本次跳过去重（请核对字段名）');
          }
        } else if (seen.has(k)) { dup++; continue; } else { seen.add(k); }
      }
      rows.push(r);
    }
    if (w.rows.length < ps) break;
    if (page === maxPages) {
      console.warn('[jztFetchAllPages] ' + method + ' 已到深分页上限 ' + maxPages + ' 页（' + (maxPages * ps) + ' 行），数据可能被截断；大批量请改用 isDownload 异步下载');
    }
  }
  if (dup) console.warn('[jztFetchAllPages] ' + method + ' 跨页重复 ' + dup + ' 行已去重（平台不保证无排序分页的稳定性）');
  return rows;
}
const _n = (v) => { if (v == null || v === '') return 0; const f = parseFloat(v); return isNaN(f) ? 0 : f; };
const _i = (v) => { if (v == null || v === '') return 0; const f = parseInt(v, 10); return isNaN(f) ? 0 : f; };
function loadNewProductsLocal(accountId) {
  const suf = accountId ? '.' + accountId : '';
  const f = path.join(__dirname, 'data', 'new_products' + suf + '.json');
  const fb = path.join(__dirname, 'data', 'new_products.json');
  let src = f;
  if (!fs.existsSync(f) && fs.existsSync(fb)) src = fb;
  try {
    if (fs.existsSync(src)) return JSON.parse(fs.readFileSync(src, 'utf8'));
  } catch (e) {}
  return { skus: [], count: 0 };
}
// 统计「近30天新品名单 ∩ 当日有推广数据的 SKU」消耗（与看板 SKU 页同口径：快车 ad.query / 智能 sku.query / 推荐 tp.adList.v2）
async function skuDailyDigest(opts) {
  const o = opts || {};
  const cfg = resolveAccountCfg(o.accountId);
  const accId = cfg._accountId || 'default';
  const accName = cfg._accountName || accId;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(o.date || '')) ? String(o.date) : yesterdayBeijing();
  if (!cfg.appKey || !cfg.appSecret || !cfg.accessToken) {
    return { ok: false, message: '京准通 API 凭证未配置或 token 缺失，请先 OAuth 授权' };
  }
  const np = loadNewProductsLocal(accId);
  const newSet = new Set();
  (np.skus || []).forEach(x => { if (x && x.sku) newSet.add(String(x.sku).trim()); });
  const BT = { kuaiche: 2, zhineng: 134217728, tuijian: 16777216 };
  const agg = {};
  const aggAdd = (sku, row) => {
    if (!sku || !newSet.has(String(sku).trim())) return;
    let a = agg[sku];
    if (!a) { a = agg[sku] = { skuId: String(sku), name: '', spent: 0, gmv: 0, cart: 0, click: 0, imp: 0, orderCnt: 0, src: {} }; }
    if (row.name && !a.name) a.name = row.name;
    a.spent += _n(row.spent); a.gmv += _n(row.gmv);
    a.cart += _i(row.cart); a.click += _i(row.click); a.imp += _i(row.imp); a.orderCnt += _i(row.orderCnt);
    a.src[row.src] = (a.src[row.src] || 0) + 1;
  };
  const srcHit = {};
  let allSpent = 0;
  const campCost = r => _n(r.cost) || _n(r.totalCost) || _n(r.spend);
  // ① 快车：ad.query 创意维度（adName 解析 skuId），口径 caliber1/orderStatus1
  try {
    const crow0 = await jztFetchAllPages(cfg, 'jingdong.ads.ibg.UniversalJosService.campaign.query',
      { startDay: day, endDay: day, businessType: BT.kuaiche, clickOrOrderDay: 0, clickOrOrderCaliber: 0, isDaily: false, giftFlag: 0, granularity: 0 });
    crow0.forEach(r => { allSpent += campCost(r); });
    const cids = crow0.map(r => r.campaignId).filter(v => v != null);
    for (const cid of cids) {
      const rows = await jztFetchAllPages(cfg, 'jingdong.ads.ibg.UniversalJosService.ad.query',
        { startDay: day, endDay: day, businessType: BT.kuaiche, campaignId: Number(cid), clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1, isDaily: false, giftFlag: 0, granularity: 0 });
      let hit = 0;
      rows.forEach(x => {
        const m = String(x.adName || '').match(/^(\d+)\s*[-_]\s*(.*)$/);
        if (!m) return;
        const sku = m[1];
        aggAdd(sku, { name: (m[2] || '').slice(0, 40), src: '快车', spent: x.cost, gmv: x.totalOrderSum, cart: x.totalCartCnt, click: x.clicks, imp: x.impressions, orderCnt: x.totalOrderCnt });
        if (newSet.has(sku)) hit++;
      });
      if (hit) srcHit['快车'] = (srcHit['快车'] || 0) + 1;
    }
  } catch (e) { if (o.debug) console.warn('[newsku-快车]', e.message); }
  // ② 智能投放：sku.query 商品总览（按计划逐个）
  try {
    const crow1 = await jztFetchAllPages(cfg, 'jingdong.ads.ibg.UniversalJosService.campaign.query',
      { startDay: day, endDay: day, businessType: BT.zhineng, clickOrOrderDay: 0, clickOrOrderCaliber: 0, isDaily: false, giftFlag: 0, granularity: 0 });
    crow1.forEach(r => { allSpent += campCost(r); });
    const zcids = crow1.map(r => r.campaignId).filter(v => v != null);
    for (const cid of zcids) {
      const rows = await jztFetchAllPages(cfg, 'jingdong.ads.ibg.UniversalJosService.sku.query',
        { startDay: day, endDay: day, businessType: BT.zhineng, campaignId: Number(cid), clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1, isDaily: false, giftFlag: 0, granularity: 0 });
      let hit = 0;
      rows.forEach(x => {
        const sku = String(x.skuId != null ? x.skuId : '');
        aggAdd(sku, { name: (x.skuBrandName || '').slice(0, 40), src: '智能', spent: x.cost, gmv: x.totalOrderSum, cart: x.totalCartCnt, click: x.clicks, imp: x.impressions, orderCnt: x.totalOrderCnt });
        if (newSet.has(sku)) hit++;
      });
      if (hit) srcHit['智能'] = (srcHit['智能'] || 0) + 1;
    }
  } catch (e) { if (o.debug) console.warn('[newsku-智能]', e.message); }
  // ③ 推荐广告：tp.adList.v2（信封 {data,system}，retrievalType0 指标）
  try {
    const crow2 = await jztFetchAllPages(cfg, 'jingdong.ads.ibg.UniversalJosService.campaign.query',
      { startDay: day, endDay: day, businessType: BT.tuijian, clickOrOrderDay: 0, clickOrOrderCaliber: 0, isDaily: false, giftFlag: 0, granularity: 0 });
    crow2.forEach(r => { allSpent += campCost(r); });
    const tcids = crow2.map(r => r.campaignId).filter(v => v != null);
    for (const cid of tcids) {
      const rows = [];
      for (let page = 1; page <= 30; page++) {
        const rt = await jztCall(cfg, 'jingdong.ads.dsp.rtb.tp.adList.v2', {
          data: { clickOrOrderDay: 0, clickOrOrderCaliber: 0, giftFlag: 0, orderStatusCategory: 1, startDay: day + ' 00:00:00', endDay: day + ' 23:59:59', campaignId: Number(cid), page: page, pageSize: 500 },
          system: { authType: '0', platformBusinessType: 'DST_JZT' }
        });
        const w = jztUnwrap(rt);
        if (!w.ok) break;
        const dd = w.inner && w.inner.data;
        const pr = dd ? (Array.isArray(dd.datas) ? dd.datas : (Array.isArray(dd.data) ? dd.data : [])) : [];
        pr.forEach(x => { if (x) rows.push(x.item || x); });
        if (!pr.length || pr.length < 500) break;
      }
      let hit = 0;
      rows.forEach(x => {
        const sku = String(x.skuId != null ? x.skuId : '');
        const m = x.retrievalType0 || {};
        aggAdd(sku, { name: (x.adName || '').slice(0, 40), src: '推荐', spent: m.cost, gmv: m.totalOrderSum, cart: m.totalCartCnt, click: m.clicks, imp: m.impressions, orderCnt: m.totalOrderCnt });
        if (newSet.has(sku)) hit++;
      });
      if (hit) srcHit['推荐'] = (srcHit['推荐'] || 0) + 1;
    }
  } catch (e) { if (o.debug) console.warn('[newsku-推荐]', e.message); }
  // 汇总
  const list = Object.values(agg).map(a => {
    a.roi = a.spent > 0 ? a.gmv / a.spent : 0;
    return a;
  }).sort((x, y) => y.spent - x.spent);
  const tot = list.reduce((s, a) => { s.spent += a.spent; s.gmv += a.gmv; s.cart += a.cart; s.click += a.click; s.imp += a.imp; s.orderCnt += a.orderCnt; return s; }, { spent: 0, gmv: 0, cart: 0, click: 0, imp: 0, orderCnt: 0 });
  const money = v => '¥' + Math.round(v * 100) / 100;
  const f2 = v => Math.round(v * 100) / 100;
  const top = list.slice(0, 6).map((a, i) => (i + 1) + '. ' + (a.name || ('SKU ' + a.skuId)) + ' 花费' + money(a.spent) + ' 成交' + money(a.gmv) + ' ROI' + f2(a.roi)).join('\n');
  const text = '【新品SKU日消耗】' + accName + ' · ' + day + '\n' +
    '新品名单 ' + (np.count || newSet.size) + ' 个，当日有推广 ' + list.length + ' 个\n' +
    '总花费 ' + money(tot.spent) + '｜成交额 ' + money(tot.gmv) + '｜ROI ' + (tot.spent > 0 ? f2(tot.gmv / tot.spent) : 0) + '\n' +
    '全店当日总消耗(快车/智能/推荐) ' + money(allSpent) + '\n' +
    '展现 ' + tot.imp + '｜点击 ' + tot.click + '｜加购 ' + tot.cart + '｜成交笔 ' + tot.orderCnt + '\n' +
    (Object.keys(srcHit).length ? '命中计划(按渠道) ' + Object.keys(srcHit).map(k => k + ':' + srcHit[k]).join(' / ') + '\n' : '') +
    (top ? 'TOP SKU：\n' + top : '当日新品无消耗');
  const digest = {
    ok: true, date: day, accountId: accId, accountName: accName,
    newListCount: np.count || newSet.size, activeSkuCount: list.length,
    allSpent: Math.round(allSpent * 100) / 100,
    totals: { spent: Math.round(tot.spent * 100) / 100, gmv: Math.round(tot.gmv * 100) / 100, roi: tot.spent > 0 ? Math.round(tot.gmv / tot.spent * 100) / 100 : 0, imp: tot.imp, click: tot.click, cart: tot.cart, orderCnt: tot.orderCnt },
    channelHitPlans: srcHit,
    top: top ? list.slice(0, 6).map(a => ({ skuId: a.skuId, name: a.name || '', spent: Math.round(a.spent * 100) / 100, gmv: Math.round(a.gmv * 100) / 100, roi: Math.round(a.roi * 100) / 100 })) : [],
    text: text
  };
  return digest;
}

// ===== 请求耗时统计（2026-12-15）：内存环形样本（每路由最近 100 次），/api/metrics（仅本机）查看 =====
const REQ_METRICS = new Map();       // key -> { count, errors, totalMs, samples:[] }
const REQ_SAMPLE_MAX = 100;
const METRICS_START = Date.now();
function metricBucket(method, pathname) {
  if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) return method + ' ' + pathname;
  return method + ' (static)';
}
function recordReqMetric(req, res) {
  try {
    const t = req._t0;
    if (t == null) return;
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    const p = String(req.url || '/').split('?')[0];
    const key = metricBucket(req.method || 'GET', p);
    let b = REQ_METRICS.get(key);
    if (!b) { b = { count: 0, errors: 0, totalMs: 0, samples: [] }; REQ_METRICS.set(key, b); }
    b.count++;
    if (res.statusCode >= 500) b.errors++;
    b.totalMs += ms;
    b.samples.push(Math.round(ms * 10) / 10);
    if (b.samples.length > REQ_SAMPLE_MAX) b.samples.shift();
  } catch (e) {}
}
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[i];
}

// ===== 静态文件内存缓存 + gzip + ETag（2026-12-15）=====
// 原实现每个请求 existsSync+statSync+readFileSync 整份 1.4MB 且 no-store 无压缩；
// 现按 mtime+size 缓存原始与 gzip 内容（启动后首次请求生成），协商缓存命中返 304。
const STATIC_CACHE = new Map();       // filePath -> { mtimeMs, size, raw:Buffer, gz:Buffer|null, etag, type }
const STATIC_CACHE_MAX_FILES = 40;
const STATIC_CACHE_MAX_BYTES = 20 * 1024 * 1024;   // 超大文件不缓存（直接读盘发送）
const GZIP_EXT = new Set(['.html', '.htm', '.css', '.js', '.json', '.svg', '.md', '.csv', '.txt']);
function loadStaticCached(filePath, contentType) {
  const st = fs.statSync(filePath);
  if (st.size > STATIC_CACHE_MAX_BYTES) {
    const raw = fs.readFileSync(filePath);
    return { mtimeMs: st.mtimeMs, size: st.size, raw, gz: null, etag: '"' + crypto.createHash('md5').update(raw).digest('hex').slice(0, 16) + '"', type: contentType };
  }
  let hit = STATIC_CACHE.get(filePath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  const raw = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  let gz = null;
  if (GZIP_EXT.has(ext) && raw.length > 1024) {
    try { gz = zlib.gzipSync(raw, { level: 6 }); } catch (e) { gz = null; }
  }
  const etag = '"' + crypto.createHash('md5').update(raw).digest('hex').slice(0, 16) + '"';
  hit = { mtimeMs: st.mtimeMs, size: st.size, raw, gz, etag, type: contentType };
  if (STATIC_CACHE.size >= STATIC_CACHE_MAX_FILES) {
    const firstKey = STATIC_CACHE.keys().next().value;
    if (firstKey) STATIC_CACHE.delete(firstKey);
  }
  STATIC_CACHE.set(filePath, hit);
  return hit;
}
function serveStaticFile(req, res, filePath, contentType) {
  try {
    let st;
    try { st = fs.statSync(filePath); } catch (e) { res.writeHead(404); res.end('Not Found'); return; }
    if (!st.isFile()) { res.writeHead(404); res.end('Not Found'); return; }
    const ent = loadStaticCached(filePath, contentType);
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'ETag': ent.etag,
      'Vary': 'Accept-Encoding'
    };
    const inm = req.headers['if-none-match'];
    if (inm && String(inm).replace(/^W\//, '') === ent.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const ae = String(req.headers['accept-encoding'] || '');
    const useGz = !!(ent.gz && ae.indexOf('gzip') >= 0);
    const body = useGz ? ent.gz : ent.raw;
    if (useGz) headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (e) {
    try { res.writeHead(500); res.end('Server Error'); } catch (e2) {}
  }
}

const server = http.createServer(async (req, res) => {
  // 2026-12-15：请求耗时统计钩子（finish 时记录）+ readBody 超限时可回 413 的响应引用
  req._jztRes = res;
  req._t0 = process.hrtime.bigint();
  res.on('finish', () => { recordReqMetric(req, res); });
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // ========== OAuth 发起授权（拼京东授权页 URL 并重定向）==========
  if (pathname === '/auth/start') {
    const config = loadConfig();
    const appKey = (config.appKey && !config.appKey.includes('***')) ? config.appKey : '<REDACTED>';
    // 回调地址取当前访问域名（cpolar 或 localhost），需与京东开放平台后台白名单一致
    const rawHost = (req.headers.host || 'localhost:8765');
    const host = rawHost.replace(/:8765$/, '');
    const isLocal = host === 'localhost' || host.endsWith('127.0.0.1');
    const scheme = isLocal ? 'http' : 'https';
    const redirectUri = scheme + '://' + host + (isLocal ? ':8765' : '') + '/auth/callback';
    const authUrl = 'https://open-oauth.jd.com/oauth2/to_login?app_key=' + encodeURIComponent(appKey) + '&response_type=code&redirect_uri=' + encodeURIComponent(redirectUri) + '&state=jd&scope=snsapi_base';
    res.writeHead(302, { 'Location': authUrl });
    res.end();
    return;
  }

  // ========== OAuth 回调（自动获取 Access Token）==========
  if (pathname === '/auth/callback') {
    const code = parsedUrl.query.code;
    if (!code) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h2 style="color:red;">❌ 缺少授权码 code</h2>');
      return;
    }

    const config = loadConfig();

    // 若本地没有有效凭证，使用内置默认应用
    if (!config.appKey || !config.appSecret || config.appKey.includes('***')) {
      config.appKey = '<REDACTED>';
      config.appSecret = '<REDACTED>';
    }

    // 再次校验：OAuth 回调使用的 app_key 必须与授权会话一致
    if (!config.appKey || !config.appSecret || config.appKey.includes('***')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h2 style="color:red;">❌ API凭证无效</h2><p>api_config.json 中的 AppKey/AppSecret 为空或被掩码（***），无法换取 Token。<br>请先在平台「API凭证配置」页面保存完整的 AppKey 和 AppSecret，再重新授权。</p>');
      return;
    }

    try {
      // 用 code 换取 access_token
      const tokenUrl = `https://open-oauth.jd.com/oauth2/access_token?app_key=${config.appKey}&app_secret=${config.appSecret}&grant_type=authorization_code&code=${code}`;
      const tokenRes = await httpsRequest(tokenUrl, { method: 'GET' });
      const tokenData = JSON.parse(tokenRes.body);

      if (tokenData.access_token) {
        config.accessToken = tokenData.access_token;
        if (tokenData.refresh_token) config.refreshToken = tokenData.refresh_token;
        // 多账号模式：同步写回当前账号，避免授权后切账号丢 token
        if (config.accounts && config.current && config.accounts[config.current]) {
          const a = config.accounts[config.current];
          a.accessToken = tokenData.access_token;
          if (tokenData.refresh_token) a.refreshToken = tokenData.refresh_token;
        }
        saveConfig(config);

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>授权成功</title><style>
          body{font-family:Arial,sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#f5f6fa;}
          .card{background:#fff;padding:40px 60px;border-radius:12px;text-align:center;box-shadow:0 4px 20px rgba(0,0,0,0.1);max-width:460px;}
          .icon{font-size:60px;margin-bottom:16px;}
          h2{color:#15803d;margin-bottom:8px;}
          p{color:#666;font-size:14px;line-height:1.8;}
          .info{background:#f0fdf4;padding:12px;border-radius:8px;margin-top:16px;font-size:12px;color:#15803d;}
          .token{font-family:monospace;font-size:11px;word-break:break-all;background:#f5f5f5;padding:8px;border-radius:4px;margin-top:8px;}
        </style></head><body>
          <div class="card">
            <div class="icon">✅</div>
            <h2>API 授权成功！</h2>
            <p>京准通 Access Token 已自动获取并保存</p>
            <div class="info">
              Access Token<br><span class="token">${tokenData.access_token}</span><br>
              有效期: ${tokenData.expires_in ? Math.round(tokenData.expires_in/86400)+'天' : '365天'}
            </div>
            <p style="margin-top:16px;">
              <a href="/" style="color:#1890ff;">👉 返回京准通自动化平台</a>
            </p>
          </div>
        </body></html>`);
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h2 style="color:red;">❌ Token获取失败</h2><pre>${JSON.stringify(tokenData, null, 2)}</pre>`);
      }
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h2 style="color:red;">❌ 网络错误</h2><p>${e.message}</p>`);
    }
    return;
  }

  // ========== API路由 ==========

  // 保存API配置（拒绝掩码占位符，防止把 1F7BDB*** 这类显示值覆盖真实凭证）
  if (pathname === '/api/save-config' && req.method === 'POST') {
    const body = await readBody(req);
    const incoming = JSON.parse(body);
    const existing = loadConfig();
    const merged = {};

    // 辅助：若新值为空或包含掩码占位符，则保留旧值
    function preserveOrUpdate(key) {
      const v = incoming[key];
      if (typeof v === 'string' && v.trim() !== '' && !v.includes('***')) {
        return v.trim();
      }
      return existing[key] || '';
    }

    merged.appKey = preserveOrUpdate('appKey');
    merged.appSecret = preserveOrUpdate('appSecret');
    merged.accessToken = preserveOrUpdate('accessToken');
    merged.refreshToken = preserveOrUpdate('refreshToken');
    merged.pin = (typeof incoming.pin === 'string') ? incoming.pin.trim() : (existing.pin || '');

    // 保留 llm 配置（大模型诊断），不被凭证保存覆盖
    if (existing.llm || incoming.llm) merged.llm = incoming.llm || existing.llm;
    // 保留 accounts / current / jxt 结构（多账号切换不丢失其它账号）
    if (existing.accounts && typeof existing.accounts === 'object') {
      merged.accounts = existing.accounts;
      // 处于多账号模式时，把本次保存的凭证同步写回当前账号，保证切回来仍是新凭证
      if (existing.current && merged.accounts[existing.current]) {
        const a = merged.accounts[existing.current];
        a.appKey = merged.appKey;
        a.appSecret = merged.appSecret;
        a.accessToken = merged.accessToken;
        a.refreshToken = merged.refreshToken;
        a.pin = merged.pin;
      }
      merged.current = existing.current;
    }
    if (existing.jxt || incoming.jxt) merged.jxt = incoming.jxt || existing.jxt;

    saveConfig(merged);
    sendJson(res, { success: true, message: '配置已保存' });
    return;
  }

  // ========== 切换当前账号（多账号）==========
  if (pathname === '/api/select-account' && req.method === 'POST') {
    let bodyStr = '';
    try { bodyStr = await readBody(req); } catch (e) {}
    let incoming = {};
    try { incoming = JSON.parse(bodyStr); } catch (e) {}
    const accountId = (incoming && incoming.accountId) || '';
    const config = loadConfig();
    if (!config.accounts || !config.accounts[accountId]) {
      sendJson(res, { success: false, message: '账号不存在：' + accountId });
      return;
    }
    const acc = config.accounts[accountId];
    config.current = accountId;
    config.appKey = acc.appKey || '';
    config.appSecret = acc.appSecret || '';
    config.accessToken = acc.accessToken || '';
    config.refreshToken = acc.refreshToken || '';
    config.pin = acc.pin || config.pin || '';
    if (acc.jxt) config.jxt = acc.jxt;
    saveConfig(config);
    sendJson(res, { success: true, accountId, accountName: acc.name || accountId });
    return;
  }

  // ========== 新增/更新一个账号（多账号）==========
  if (pathname === '/api/save-account' && req.method === 'POST') {
    let bodyStr = '';
    try { bodyStr = await readBody(req); } catch (e) {}
    let inc = {};
    try { inc = JSON.parse(bodyStr); } catch (e) {}
    const name = (inc && inc.name) ? String(inc.name).trim() : '';
    if (!name) {
      sendJson(res, { success: false, message: '账号名称不能为空' });
      return;
    }
    const config = loadConfig();
    // 旧单账号格式（顶层有凭证但无 accounts）：自动归档为 default 账号，避免原账号丢失
    if (!config.accounts || typeof config.accounts !== 'object') {
      config.accounts = {};
      if (config.appKey || config.accessToken) {
        config.accounts['default'] = {
          name: config.pin || '默认账号',
          appKey: config.appKey || '',
          appSecret: config.appSecret || '',
          accessToken: config.accessToken || '',
          refreshToken: config.refreshToken || '',
          pin: config.pin || ''
        };
        config.current = 'default';
      }
    }
    const id = (inc && inc.id) ? String(inc.id).trim() : ('acc_' + Date.now().toString(36));
    config.accounts[id] = {
      name,
      appKey: (inc.appKey || '').trim(),
      appSecret: (inc.appSecret || '').trim(),
      accessToken: (inc.accessToken || '').trim(),
      refreshToken: (inc.refreshToken || '').trim(),
      pin: (inc.pin || '').trim(),
      jxt: inc.jxt || null
    };
    if (!config.current) config.current = id;
    if (inc.setCurrent) config.current = id;
    saveConfig(config);
    const accounts = Object.keys(config.accounts).map(k => ({ id: k, name: config.accounts[k].name || k, pin: config.accounts[k].pin || '' }));
    sendJson(res, { success: true, accountId: id, accountName: name, accounts, current: config.current });
    return;
  }

  // 加载API配置（返回完整凭证给本地可信前端）
  if (pathname === '/api/load-config') {
    const config = loadConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      appKey: config.appKey || '',
      appSecret: config.appSecret || '',
      accessToken: config.accessToken || '',
      refreshToken: config.refreshToken || '',
      pin: config.pin || '',
      // 仅暴露模型名（不暴露 apiKey），供前端大模型 API 调整日志展示
      llmModel: (config.llm && config.llm.model) ? config.llm.model : '',
      configured: !!(config.appKey && config.appSecret),
      accounts: (config.accounts && typeof config.accounts === 'object') ? Object.keys(config.accounts).map(id => ({ id, name: config.accounts[id].name || id, pin: config.accounts[id].pin || '' })) : [],
      current: config.current || ''
    }));
    return;
  }

  // 测试API连接
  if (pathname === '/api/test-connection' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置AppKey和AppSecret' });
      return;
    }
    try {
      // 调用余额查询接口测试连接
      const result = await callJztAPI(
        'jingdong.financeopenapi.subaccount.allbalance.get',
        {},
        config
      );
      const success = !result.error_response;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success,
        message: success ? 'API连接成功' : (result.error_response?.zh_desc || '连接失败'),
        data: success ? result : null
      }));
    } catch (e) {
      sendJson(res, { success: false, message: '网络错误: ' + e.message });
    }
    return;
  }

  // ===== 低效SKU自动暂停 · 本地确认端点（仅 127.0.0.1 可访问） =====
  // 飞书卡片按钮打开 http://127.0.0.1:8765/api/sku-pause-approve?token=xxx
  // 用户在浏览器点确认后，才由 sku_roi_auto_pause.js --execute 真正写回京准通。
  if (pathname === '/api/sku-pause-approve') {
    const remote = String(req.socket.remoteAddress || '');
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('仅允许本机访问'); return;
    }
    const pendingDir = path.join(__dirname, 'data', 'sku_auto_pause');
    const pendingFile = t => path.join(pendingDir, 'pending_' + t + '.json');
    const validToken = t => /^[a-f0-9]{12}$/.test(String(t || ''));
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
    const page = (title, body) => '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>' + esc(title) + '</title><style>body{font-family:-apple-system,"Microsoft YaHei",sans-serif;max-width:780px;margin:36px auto;padding:0 18px;color:#222;line-height:1.6}' +
      'h1{font-size:22px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #e3e8f5;padding:7px 9px;text-align:left}th{background:#f6f8fc}' +
      'button{padding:10px 22px;border:0;border-radius:6px;cursor:pointer;font-size:14px;margin-right:10px}.primary{background:#d9383b;color:#fff}.ghost{background:#eef1f6;color:#333}' +
      '.box{background:#f8f9fc;border:1px solid #e3e8f5;border-radius:8px;padding:14px;margin:16px 0}code{background:#f2f4f8;padding:2px 5px;border-radius:4px}</style></head><body>' + body + '</body></html>';

    if (req.method === 'GET') {
      const token = parsedUrl.query.token || '';
      if (!validToken(token)) { res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page('无效令牌', '<h1>无效令牌</h1><p>请从飞书卡片重新打开确认链接。</p>')); return; }
      const f = pendingFile(token);
      if (!fs.existsSync(f)) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page('清单不存在', '<h1>清单不存在或已清理</h1><p>令牌：<code>' + esc(token) + '</code></p>')); return; }
      // 飞书卡片按钮直连：?action=confirm / ?action=cancel —— 打开即自动提交，随后显示结果
      const qAction = String(parsedUrl.query.action || '').toLowerCase();
      if (qAction === 'plan') {
        // 计划级暂停：?action=plan&plan=<channel:campaignId>&sku=<skuId>
        const planKey = String(parsedUrl.query.plan || '');
        const skuId = String(parsedUrl.query.sku || '');
        let p;
        try { p = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { p = null; }
        if (!p || !/^[a-z]+:\d+$/.test(planKey) || !/^\d+$/.test(skuId)) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(page('参数无效', '<h1>参数无效</h1><p>请从飞书卡片重新打开计划暂停链接。</p>')); return;
        }
        const item = (p.items || []).find(x => String(x.skuId) === skuId);
        const pl = item && (item.plans || []).find(x => x.key === planKey);
        if (!pl) {
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(page('计划不存在', '<h1>该计划不在本批次清单中</h1><p>可能清单已更新，请重新打开最新卡片。</p>')); return;
        }
        const label = (pl.channel === 'kuaiche' ? '搜索快车' : '推荐广告') + '·' + (pl.name || planKey);
        // 打开即执行：飞书 webhook 机器人按钮只能跳链接，无法在卡片内回调，
        // 所以这里省掉「再点一次确认」——页面加载后自动提交，只把结果留给用户看。
        const body = '<h1>正在暂停…</h1>' +
          '<div class="box" id="st">SKU：<b>' + esc(skuId) + '</b><br>计划：<b>' + esc(label) + '</b><br>' +
          '正在暂停该计划下的 <b>' + ((pl.adIds || []).length) + '</b> 个创意（可恢复），请稍候…</div>' +
          '<script>(function(){var t=' + JSON.stringify(token) + ',pl=' + JSON.stringify(planKey) + ',sk=' + JSON.stringify(skuId) + ';' +
          'fetch("/api/sku-pause-approve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:t,action:"plan",plan:pl,sku:sk})})' +
          '.then(function(r){return r.text()}).then(function(h){document.open();document.write(h);document.close()})' +
          '.catch(function(e){var s=document.getElementById("st");if(s)s.innerHTML="提交失败："+e.message})})()</script>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('SKU 计划级暂停确认', body));
        return;
      }
      if (qAction === 'confirm' || qAction === 'cancel') {
        const label = qAction === 'confirm' ? '确认执行暂停' : '取消本次';
        const body = '<h1>SKU 自动暂停 · ' + label + '</h1>' +
          '<div class="box" id="st">正在提交…</div><div id="out"></div>' +
          '<script>(function(){var t=' + JSON.stringify(token) + ',a=' + JSON.stringify(qAction) + ';' +
          'fetch("/api/sku-pause-approve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:t,action:a})})' +
          '.then(function(r){return r.text()}).then(function(h){document.getElementById("out").innerHTML=h;' +
          'document.getElementById("st").innerHTML="已提交，结果见下方，可关闭本页。"})' +
          '.catch(function(e){document.getElementById("st").innerHTML="提交失败："+e.message})})()</script>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('SKU 自动暂停 · ' + label, body));
        return;
      }
      let p;
      try { p = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page('读取失败', '<h1>读取待确认清单失败</h1><p>' + esc(e.message) + '</p>')); return; }
      const expired = new Date(p.expiresAt).getTime() < Date.now();
      let body = '<h1>SKU 自动暂停确认</h1><div class="box">账号：<b>' + esc(p.account || '') + '</b><br>' +
        '统计区间：' + esc(p.range && p.range.start) + ' ~ ' + esc(p.range && p.range.end) + '（T-' + esc(p.lookbackDays || p.days || 7) + ' ~ 当天，含当日）<br>' +
        '拟暂停 <b>' + (p.items || []).length + '</b> 个 SKU ｜ 令牌 <code>' + esc(token) + '</code><br>' +
        '有效期至：' + esc(new Date(p.expiresAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })) + '</div>';
      if (p.status === 'executed') {
        body += '<div class="box"><b>该批次已执行</b><br>成功 ' + ((p.doneSkus || []).length) + ' 个，失败 ' + ((p.failedSkus || []).length) + ' 个。</div>';
      } else if (p.status === 'cancelled') {
        body += '<div class="box"><b>该批次已取消</b>，未做任何写回。</div>';
      } else if (p.status === 'running') {
        body += '<div class="box"><b>正在执行中</b>，结果会推送到飞书。</div>';
      } else if (expired) {
        body += '<div class="box"><b>确认已过期</b>（24 小时），未做任何写回。请重新生成清单。</div>';
      } else {
        body += '<table><thead><tr><th>#</th><th>SKU ID</th><th>窗口消耗</th><th>ROI</th><th>可暂停创意</th><th>计划（消耗 / ROI）</th></tr></thead><tbody>' +
          (p.items || []).map((x, i) => {
            const ch = Object.keys(x.channels || {}).map(k => (k === 'kuaiche' ? '快车' : '推荐') + ' ' + ((x.channels[k].adIds || []).length) + '个').join(' / ');
            const ps = (x.plans || []).map(pl =>
              (pl.channel === 'kuaiche' ? '快车' : '推荐') + '·' + (pl.name || pl.campaignId) +
              ' ¥' + Number(pl.spend || 0).toFixed(2) + ' / ' + Number(pl.roi || 0).toFixed(2)
            ).join('<br>');
            return '<tr><td>' + (i + 1) + '</td><td>' + esc(x.skuId) + '</td><td>¥' + Number(x.spend || 0).toFixed(2) + '</td><td>' + Number(x.roi || 0).toFixed(2) + '</td><td>' + esc(ch) + '</td><td>' + (ps || '—') + '</td></tr>';
          }).join('') + '</tbody></table>' +
          '<div class="box">SKU 只做暂停：仅快车/推荐创意（可恢复）；不删除素材、不移除SKU、不暂停智能投放计划、不做单元级暂停。单日上限 ' + esc(p.maxN) + ' 个；暂停后 ROI 回升 > 8 会自动开启。</div>' +
          '<button class="primary" id="okBtn">确认暂停</button><button class="ghost" id="noBtn">取消</button>' +
          '<script>(function(){var t=' + JSON.stringify(token) + ';function call(action,btn){btn.disabled=true;btn.textContent="提交中...";' +
          'fetch("/api/sku-pause-approve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:t,action:action})})' +
          '.then(function(r){return r.text()}).then(function(h){document.open();document.write(h);document.close()})' +
          '.catch(function(e){alert("提交失败："+e.message);btn.disabled=false})}document.getElementById("okBtn").onclick=function(){call("confirm",this)};' +
          'document.getElementById("noBtn").onclick=function(){call("cancel",this)}})()</script>';
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(page('SKU 自动暂停确认', body));
      return;
    }

    if (req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { body = {}; }
      const token = body.token;
      const action = body.action;
      if (!validToken(token)) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ success: false, message: '无效令牌' })); return; }
      const f = pendingFile(token);
      if (!fs.existsSync(f)) { res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ success: false, message: '清单不存在' })); return; }
      const p = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (action === 'cancel') {
        p.status = 'cancelled'; p.cancelledAt = new Date().toISOString(); fs.writeFileSync(f, JSON.stringify(p, null, 2), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('已取消', '<h1>已取消</h1><div class="box">令牌 <code>' + esc(token) + '</code> 未做任何写回。</div>'));
        return;
      }
      if (action !== 'confirm' && action !== 'plan') { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ success: false, message: '未知操作' })); return; }
      if (action === 'plan') {
        const autoPausePlan = require('./sku_roi_auto_pause.js');
        const planKey = String(body.plan || '');
        const skuId = String(body.sku || '');
        autoPausePlan.pausePlan({ token: token, plan: planKey, sku: skuId, quiet: true }).then(r => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(page('已执行', '<h1>' + (r.fail ? '已执行（部分失败）' : '✅ 已暂停') + '</h1><div class="box">SKU <code>' + esc(skuId) + '</code><br>计划 <code>' + esc(planKey) + '</code><br>暂停 <b>' + r.ok + '</b> 个创意' + (r.fail ? '，失败 <b>' + r.fail + '</b> 个（' + esc(r.msg || '') + '）' : '') + '。<br>该动作可恢复（创意级），本页可关闭。</div>'));
        }).catch(e => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(page('执行失败', '<h1>计划级暂停失败</h1><div class="box">' + esc(e && e.message ? e.message : String(e)) + '</div>'));
        });
        return;
      }
      if (p.status !== 'pending') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('状态已变更', '<h1>状态已变更</h1><div class="box">当前状态：' + esc(p.status) + '，未重复执行。</div>'));
        return;
      }
      if (new Date(p.expiresAt).getTime() < Date.now()) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('已过期', '<h1>确认已过期</h1><div class="box">请重新生成清单。</div>'));
        return;
      }
      p.status = 'running'; p.confirmedAt = new Date().toISOString(); fs.writeFileSync(f, JSON.stringify(p, null, 2), 'utf8');
      // 直接在服务进程内执行，不再 spawn 子进程（计划任务启动的服务对子进程有 job object 限制，实测 exit=5）
      const autoPause = require('./sku_roi_auto_pause.js');
      const logFile = path.join(pendingDir, 'run_' + token + '.log');
      autoPause.execute({ token: token, fromServer: true }).then(r => {
        try { fs.appendFileSync(logFile, '[' + new Date().toISOString() + '] done ' + JSON.stringify(r) + '\n'); } catch (e) {}
      }).catch(e => {
        try {
          const cur = JSON.parse(fs.readFileSync(f, 'utf8'));
          if (cur.status === 'running') { cur.status = 'pending'; fs.writeFileSync(f, JSON.stringify(cur, null, 2), 'utf8'); }
        } catch (_) {}
        try { fs.appendFileSync(logFile, '[' + new Date().toISOString() + '] error ' + (e && e.stack ? e.stack : e) + '\n'); } catch (_) {}
      });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(page('已提交', '<h1>已提交执行</h1><div class="box">批次 <code>' + esc(token) + '</code> 已确认，正在暂停 ' + (p.items || []).length + ' 个 SKU。<br>执行结果会推送到飞书，可关闭本页。</div>'));
      return;
    }
  }

  // ===== 统一 ROI 快照接口（仅 127.0.0.1 可访问） =====
  // GET /api/roi-data?type=sku|kw|dmp|all&days=7&end=YYYY-MM-DD&minSpend=100&maxRoi=8
  //                    &hitOnly=0&limit=500&format=json|csv&fresh=1
  // SKU 读 data/sku_roi_daily/sku_roi_all_<end>.json 快照（fresh=1 触发后台重新取数）
  // 关键词 / 人群实时走官方 API（复用 kw_roi_alert.js / dmp_roi_alert.js 的 collect）
  if (pathname === '/api/roi-data') {
    const remote = String(req.socket.remoteAddress || '');
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('仅允许本机访问'); return;
    }
    const lib = require('./roi_alert_lib.js');
    const q = parsedUrl.query || {};
    const numOk = (v, d) => { const n = Number(v); return isFinite(n) && n >= 0 ? n : d; };
    const rawType = String(q.type || 'all').toLowerCase();
    const ALL_TYPES = ['sku', 'kw', 'dmp'];
    const types = rawType === 'all' ? ALL_TYPES.slice() : (ALL_TYPES.indexOf(rawType) >= 0 ? [rawType] : null);
    const sendJson = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    if (!types) { sendJson(400, { ok: false, message: 'type 只能是 sku / kw / dmp / all' }); return; }

    const days = Math.max(1, Math.min(90, Math.round(numOk(q.days, 7))));
    const end = /^\d{4}-\d{2}-\d{2}$/.test(String(q.end || '')) ? String(q.end) : lib.beijingToday();
    const start = lib.shiftDay(end, -days);
    const minSpend = numOk(q.minSpend, 100);
    const maxRoi = numOk(q.maxRoi, 8) || 8;
    const hitOnly = String(q.hitOnly || '0') === '1';
    const limit = q.limit != null && String(q.limit) !== '' ? Math.max(0, Math.round(numOk(q.limit, 500))) : 500;
    const fmt = String(q.format || 'json').toLowerCase();
    const take = arr => (limit > 0 ? arr.slice(0, limit) : arr);
    const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

    const out = {
      ok: true, generatedAt: new Date().toISOString(),
      range: { start: start, end: end, days: days },
      filter: { minSpend: minSpend, maxRoi: maxRoi },
      account: null, sources: {}, summary: {}, data: {}, errors: []
    };

    // ---- SKU：读快照 ----
    const runSku = async () => {
      const t0 = Date.now();
      const dir = path.join(__dirname, 'data', 'sku_roi_daily');
      const wantFile = 'sku_roi_all_' + end + '.json';
      let file = wantFile, exact = true;
      if (!fs.existsSync(path.join(dir, wantFile))) {
        let files = [];
        try { files = fs.readdirSync(dir).filter(f => /^sku_roi_all_\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort(); } catch (e) { files = []; }
        if (!files.length) {
          out.sources.sku = { source: 'none', ms: Date.now() - t0, message: '缺少 SKU 快照，先跑 node sku_roi_daily.js --dump-all --end=' + end };
          out.summary.sku = { total: 0, hitCount: 0, spend: 0, gmv: 0, roi: 0, hitSpend: 0 };
          out.data.sku = { total: 0, hits: [] };
          out.errors.push({ type: 'sku', note: '缺少 SKU 快照文件 ' + wantFile });
          return;
        }
        file = files[files.length - 1]; exact = false;
      }
      const d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      const rows = (d.skus || []).map(s => ({
        kind: 'sku', id: s.skuId, name: s.name,
        spend: r2(s.spend), gmv: r2(s.gmv), roi: r2(s.roi),
        byChannel: Object.keys(s.byChannel || {}).reduce((o, k) => { o[k] = r2(s.byChannel[k]); return o; }, {}),
        planCount: Object.keys(s.byPlan || {}).length
      }));
      const hits = rows.filter(x => x.spend >= minSpend && x.roi < maxRoi).sort((a, b) => b.spend - a.spend);
      const ts = rows.reduce((s, x) => s + x.spend, 0);
      const tg = rows.reduce((s, x) => s + x.gmv, 0);
      const drg = d.range || {};
      const dStart = typeof drg === 'string' || Array.isArray(drg) ? (drg[0] || null) : (drg.start || null);
      const dEnd = typeof drg === 'string' || Array.isArray(drg) ? (drg[1] || null) : (drg.end || null);
      out.sources.sku = {
        source: exact ? 'snapshot' : 'snapshot-latest', file: file, exact: exact,
        generatedAt: d.generatedAt || null,
        snapshotRange: { start: dStart, end: dEnd },
        windowOK: dStart === start && dEnd === end,
        ms: Date.now() - t0
      };
      out.summary.sku = {
        total: rows.length, hitCount: hits.length,
        spend: r2(ts), gmv: r2(tg), roi: ts > 0 ? r2(tg / ts) : 0,
        hitSpend: r2(hits.reduce((s, x) => s + x.spend, 0)),
        hitGmv: r2(hits.reduce((s, x) => s + x.gmv, 0))
      };
      out.data.sku = { total: rows.length, hits: take(hits) };
      if (!hitOnly) out.data.sku.rows = take(rows);
      if (!exact) out.errors.push({ type: 'sku', note: '没有 ' + end + ' 的 SKU 快照，已退回 ' + file + '，口径可能不符' });
      if (out.sources.sku && !out.sources.sku.windowOK) out.errors.push({ type: 'sku', note: 'SKU 快照窗口是 ' + dStart + ' ~ ' + dEnd + '，与请求的 ' + start + ' ~ ' + end + ' 不一致（SKU 取数慢，快照按日复用；需要当前窗口请加 fresh=1）' });
    };

    // 60 秒内存缓存：同样的取数条件不重复打京东接口（limit/format 变化仍可复用）
    const CACHE = (global.__roiDataCache = global.__roiDataCache || new Map());
    const ckOf = (t) => [t, start, end, days, minSpend, maxRoi].join('|');
    const cget = (t) => { const v = CACHE.get(ckOf(t)); return v && Date.now() - v.t < 60000 ? v.d : null; };
    const cset = (t, d) => {
      CACHE.set(ckOf(t), { t: Date.now(), d: d });
      if (CACHE.size > 60) { const k0 = CACHE.keys().next().value; CACHE.delete(k0); }
    };

    // ---- 关键词：实时 ----
    const runKw = async () => {
      const t0 = Date.now();
      let d = cget('kw'); const fromCache = !!d;
      if (!d) { d = await require('./kw_roi_alert.js').collect({ start: start, end: end, days: days, minSpend: minSpend, maxRoi: maxRoi }); cset('kw', d); }
      out.account = out.account || d.accName;
      out.sources.kw = { source: fromCache ? 'cache' : 'live', ms: Date.now() - t0 };
      out.summary.kw = {
        total: d.all.length, hitCount: d.hits.length,
        spend: r2(d.totalSpend), gmv: r2(d.totalGmv), roi: d.totalSpend > 0 ? r2(d.totalGmv / d.totalSpend) : 0,
        hitSpend: r2(d.hitSpend), hitGmv: r2(d.hitGmv)
      };
      const mapRow = a => ({
        kind: 'kw', id: a.keywordId || null, name: a.word,
        spend: r2(a.spend), gmv: r2(a.gmv), roi: r2(a.roi),
        bid: a.pcBid != null ? a.pcBid : null, wlBid: a.wlBid != null ? a.wlBid : null,
        units: a.units || (a.members || []).length,
        multi: !!(a.multi || (a.members || []).length > 1),
        campaignName: a.campaignName || '', groupName: a.groupName || ''
      });
      out.data.kw = { total: d.all.length, hits: take(d.hits.map(mapRow)) };
      if (!hitOnly) out.data.kw.rows = take(d.all.map(mapRow));
      if ((d.notes || []).length) out.errors.push({ type: 'kw', note: d.notes.join('；') });
    };

    // ---- 人群：实时 ----
    const runDmp = async () => {
      const t0 = Date.now();
      let d = cget('dmp'); const fromCache = !!d;
      if (!d) { d = await require('./dmp_roi_alert.js').collect({ start: start, end: end, days: days, minSpend: minSpend, maxRoi: maxRoi }); cset('dmp', d); }
      out.account = out.account || d.accName;
      out.sources.dmp = { source: fromCache ? 'cache' : 'live', ms: Date.now() - t0 };
      out.summary.dmp = {
        total: d.rows.length, crowdCount: (d.crowds || []).length, hitCount: d.hits.length,
        writableHitCount: (d.hitWritable || []).length,
        spend: r2(d.totalSpend), gmv: r2(d.totalGmv), roi: d.totalSpend > 0 ? r2(d.totalGmv / d.totalSpend) : 0,
        hitSpend: r2(d.hitSpend), hitGmv: r2(d.hitGmv)
      };
      const mapRow = r => ({
        kind: 'dmp', id: r.dmpId, name: r.name,
        spend: r2(r.spend), gmv: r2(r.gmv), roi: r2(r.roi),
        premium: r.premium, premReady: !!r.premReady, writable: !!r.writable,
        businessLabel: r.btList || '', units: r.units || 0, multi: !!r.multi,
        campaignName: r.campaignName || '', groupName: r.groupName || ''
      });
      out.data.dmp = { total: d.rows.length, hits: take(d.hits.map(mapRow)) };
      if (!hitOnly) out.data.dmp.rows = take(d.rows.map(mapRow));
      if ((d.notes || []).length) out.errors.push({ type: 'dmp', note: d.notes.join('；') });
    };

    // fresh=1：后台重新取 SKU 全量（不阻塞本次返回）
    if (String(q.fresh || '') === '1' && types.indexOf('sku') >= 0) {
      try {
        const cp = require('child_process');
        const child = cp.spawn(process.execPath,
          [path.join(__dirname, 'sku_roi_daily.js'), '--dump-all', '--end=' + end, '--days=' + String(days)],
          { cwd: __dirname, detached: true, stdio: 'ignore' });
        child.unref();
        out.skuRefreshing = true;
      } catch (e) {
        out.errors.push({ type: 'sku', note: '触发 SKU 重新取数失败: ' + e.message });
      }
    }

    const wall0 = Date.now();
    const settled = await Promise.allSettled(types.map(t => (t === 'sku' ? runSku() : t === 'kw' ? runKw() : runDmp())));
    settled.forEach((r, i) => {
      if (r.status === 'rejected') {
        const t = types[i];
        out.errors.push({ type: t, note: String((r.reason && r.reason.message) || r.reason) });
        out.sources[t] = out.sources[t] || { source: 'error' };
        out.summary[t] = out.summary[t] || { total: 0, hitCount: 0, spend: 0, gmv: 0, roi: 0, hitSpend: 0 };
        out.data[t] = out.data[t] || { total: 0, hits: [] };
      }
    });
    out.ms = Date.now() - wall0;

    if (fmt === 'csv') {
      const lines = ['kind,id,name,spend,gmv,roi,extra'];
      const q1 = s => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
      for (const t of types) {
        const arr = (out.data[t] && out.data[t].hits) || [];
        for (const x of arr) {
          const extra = t === 'kw' ? 'bid=' + (x.bid == null ? '' : x.bid) + ';units=' + (x.units || '')
            : t === 'dmp' ? 'premium=' + (x.premium == null ? '' : x.premium) + ';bt=' + (x.businessLabel || '') + ';writable=' + (x.writable ? 1 : 0)
              : 'plans=' + (x.planCount || 0) + ';ch=' + JSON.stringify(x.byChannel || {});
          lines.push([x.kind, x.id, q1(x.name), x.spend, x.gmv, x.roi, q1(extra)].join(','));
        }
      }
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="roi_' + end + '.csv"'
      });
      res.end('\ufeff' + lines.join('\n'));
      return;
    }
    sendJson(200, out);
    return;
  }

  // ===== 关键词出价下调 / 人群溢价下调 · 本地确认端点（仅 127.0.0.1 可访问） =====
  // 飞书卡片按钮打开 http://127.0.0.1:8765/api/roi-approve?target=kw|dmp&token=xxx
  // 按 pending.kind 复用同一套确认页；只有本机点确认后才真正写回京准通。
  if (pathname === '/api/roi-approve') {
    const remote = String(req.socket.remoteAddress || '');
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('仅允许本机访问'); return;
    }
    const TARGETS = {
      kw: { dir: path.join(__dirname, 'data', 'kw_auto_pause'), mod: './kw_roi_alert.js', label: '关键词', unit: '个词', verb: '出价调整' },
      dmp: { dir: path.join(__dirname, 'data', 'dmp_auto_pause'), mod: './dmp_roi_alert.js', label: '人群', unit: '条', verb: '溢价调整' }
    };
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const page = (title, body) => '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>' + esc(title) + '</title><style>body{font-family:-apple-system,"Microsoft YaHei",sans-serif;max-width:820px;margin:36px auto;padding:0 18px;color:#222;line-height:1.6}' +
      'h1{font-size:22px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #e3e8f5;padding:7px 9px;text-align:left}th{background:#f6f8fc}' +
      'button{padding:9px 18px;border:0;border-radius:6px;cursor:pointer;font-size:13px;margin-right:8px}.primary{background:#d9383b;color:#fff}' +
      '.num{width:84px;padding:6px 8px;border:1px solid #d6dbe6;border-radius:6px;font-size:13px;text-align:center}' +
      '.apply{background:#d9383b;color:#fff;border:0;border-radius:6px;padding:7px 13px;font-size:12px;cursor:pointer}' +
      '.apply.done{background:#f6ffed;color:#237804;border:1px solid #b7eb8f;cursor:default}' +
      '.apply:disabled{opacity:.6;cursor:default}td .sub{color:#8c8c8c;font-size:11px}td .cur{color:#555}' +
      '.hint{color:#b26a00;font-size:11px;cursor:pointer;text-decoration:underline dotted}tr.hi{background:#fffbe6}' +
      '.msg{color:#237804;font-size:11px;margin-left:6px}' +
      '.ghost{background:#eef1f6;color:#333}.mini{padding:5px 10px;font-size:12px;background:#ffe7e7;color:#a8071a;border:1px solid #ffccc7}' +
      '.box{background:#f8f9fc;border:1px solid #e3e8f5;border-radius:8px;padding:14px;margin:16px 0}code{background:#f2f4f8;padding:2px 5px;border-radius:4px}</style></head><body>' + body + '</body></html>';
    const validToken = t => /^[a-f0-9]{12}$/.test(String(t || ''));

    const findPending = t => {
      for (const k of Object.keys(TARGETS)) {
        const f = path.join(TARGETS[k].dir, 'pending_' + t + '.json');
        if (fs.existsSync(f)) return { kind: k, file: f };
      }
      return null;
    };

    const renderList = (kind, p, token, focusKey) => {
      const T = TARGETS[kind];
      const isKw = kind === 'kw';
      const expired = new Date(p.expiresAt).getTime() < Date.now();
      const items = p.items || [];
      const lo = isKw ? 0.1 : 10;
      const hi = isKw ? 100 : 1000;
      const unitTxt = isKw ? '元' : '%';
      let body = '<h1>' + T.label + T.verb + '</h1><div class="box">账号：<b>' + esc(p.account || '') + '</b><br>' +
        '统计区间：' + esc(p.range && p.range.start) + ' ~ ' + esc(p.range && p.range.end) +
        '（T-' + esc(p.lookbackDays || p.days || 7) + ' ~ 当天，含当日）<br>' +
        '本批 ' + items.length + T.unit + ' ｜ 令牌 <code>' + esc(token) + '</code><br>' +
        '有效期至：' + esc(new Date(p.expiresAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })) + '</div>';
      if (p.status === 'executed') {
        body += '<div class="box"><b>该批次已执行</b><br>成功 ' + ((p.doneItems || []).length) + ' ' + T.unit +
          (p.results ? '（接口成功 ' + (p.results.ok != null ? p.results.ok : '-') + ' / 失败 ' + (p.results.fail != null ? p.results.fail : '-') + '）' : '') + '。</div>';
      } else if (p.status === 'cancelled') {
        body += '<div class="box"><b>该批次已取消</b>，未做任何写回。</div>';
      } else if (p.status === 'running') {
        body += '<div class="box"><b>正在执行中</b>，结果会推送到飞书。</div>';
      } else if (expired) {
        body += '<div class="box"><b>确认已过期</b>（24 小时），未做任何写回。请重新生成清单。</div>';
      } else {
        const head = isKw
          ? '<tr><th>#</th><th>关键词</th><th>消耗</th><th>成交</th><th>ROI</th><th>当前出价</th><th>填写新出价</th><th>操作</th></tr>'
          : '<tr><th>#</th><th>人群</th><th>消耗</th><th>成交</th><th>ROI</th><th>当前溢价</th><th>填写新溢价</th><th>操作</th></tr>';
        let focusIdx = -1;
        const rows = items.map((x, i) => {
          if (focusKey && String(x.key) === String(focusKey)) focusIdx = i;
          const cur = isKw ? Number(x.bid || 0) : Number(x.premium || 0);
          const sug = isKw ? Number(x.newBid || 0) : Number(x.newPremium || 0);
          const name = isKw ? (x.word || '') : (x.name || '');
          const subTxt = isKw ? (x.multi && x.units ? x.units + ' 个单元' : '') : String(x.btList || '');
          const curTxt = isKw ? '¥' + cur.toFixed(2) : '+' + cur + '%';
          return '<tr id="row' + i + '"><td>' + (i + 1) + '</td>' +
            '<td><b>' + esc(name) + '</b>' + (subTxt ? '<br><span class="sub">' + esc(subTxt) + '</span>' : '') + '</td>' +
            '<td>¥' + Number(x.spend || 0).toFixed(2) + '</td>' +
            '<td>¥' + Number(x.gmv || 0).toFixed(2) + '</td>' +
            '<td>' + Number(x.roi || 0).toFixed(2) + '</td>' +
            '<td class="cur">' + curTxt + '</td>' +
            '<td><input class="num" id="v' + i + '" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" onclick="event.stopPropagation()" onfocus="event.stopPropagation()" value="' + cur + '"> ' + unitTxt +
            (sug ? '<br><span class="hint" onclick="event.stopPropagation();fillSug(' + i + ',' + sug + ')">建议 ' + (isKw ? '¥' + sug.toFixed(2) : '+' + sug + '%') + '，点此填入</span>' : '') +
            '</td>' +
            '<td><button type="button" class="apply" id="b' + i + '" onclick="applyOne(' + i + ')">应用</button><span class="msg" id="m' + i + '"></span></td></tr>';
        }).join('');
        const guard = isKw
          ? '出价范围 ¥' + lo.toFixed(1) + ' ~ ¥' + hi + '（京东按 ¥0.1 粒度取整，填 0.45 会落成 0.5）。在输入框里填你想要的出价后点「应用」，或回车；也可点下方「建议 ¥x」自动填入。建议值只降不升，手工输入按你填的值写入该词的所有单元。不删除关键词、不改匹配类型、不动计划预算。'
          : '溢价范围 ' + lo + '% ~ ' + hi + '%（整数百分比）。在输入框里填你想要的溢价后点「应用」，或回车；也可点下方「建议 +x%」自动填入。只有购物触点/推荐能真实写入，快车/站外回读不变会记失败。不删除人群、不解绑、不动出价。';
        body += '<table><thead>' + head + '</thead><tbody>' + rows + '</tbody></table>' +
          '<div class="box">' + guard + '<br>ROI 回升 > 8 且消耗达标后，由回补任务把<b>原值</b>写回。</div>' +
          '<button type="button" class="primary" id="okBtn">应用所有填写的值</button><button type="button" class="ghost" id="sugBtn">按建议值全部应用</button><button type="button" class="ghost" id="noBtn">取消本次</button>' +
          '<span class="msg" id="allMsg"></span>' +
          '<script>(function(){var T=' + JSON.stringify(token) + ',TG=' + JSON.stringify(kind) + ',' +
          'KEYS=' + JSON.stringify(items.map(x => x.key)) + ',FOCUS=' + JSON.stringify(focusIdx) +
          ',CUR=' + JSON.stringify(items.map(x => isKw ? Number(x.bid || 0) : Number(x.premium || 0))) +
          ',LO=' + lo + ',HI=' + hi + ';' +
          'function post(o){return fetch(' + JSON.stringify('/api/roi-approve') + ',{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(o)}).then(function(r){return r.json()})}' +
          'function html(action,btn){if(btn)btn.disabled=true;' +
          'fetch(' + JSON.stringify('/api/roi-approve') + ',{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:T,target:TG,action:action})})' +
          '.then(function(r){return r.text()}).then(function(h){document.open();document.write(h);document.close()})' +
          '.catch(function(e){alert("提交失败："+e.message);if(btn)btn.disabled=false})}' +
          'window.fillSug=function(i,v){var el=document.getElementById("v"+i);el.value=v;el.focus();el.select()};' +
          'window.applyOne=function(i){var inp=document.getElementById("v"+i),btn=document.getElementById("b"+i),msg=document.getElementById("m"+i);' +
          'var raw=String(inp.value).trim();if(raw===""){alert("请先输入要调整到的数值");return}' +
          'var v=Number(raw);if(!isFinite(v)){alert("请输入数字");return}' +
          'if(v<' + lo + '||v>' + hi + '){alert("超出允许范围：' + lo + ' ~ ' + hi + '");return}' +
          'btn.disabled=true;btn.textContent="提交中";msg.textContent="";' +
          'post({token:T,target:TG,action:"apply",item:KEYS[i],value:v,json:true}).then(function(j){' +
          'if(j&&j.success){btn.textContent="已应用";btn.className="apply done";msg.textContent=j.message||"已写入";document.getElementById("row"+i).className="";}' +
          'else{btn.disabled=false;btn.textContent="应用";msg.textContent="";alert("失败："+((j&&j.message)||"未知错误"))}})' +
          '.catch(function(e){btn.disabled=false;btn.textContent="应用";alert("提交失败："+e.message)})};' +
          'for(var q=0;q<KEYS.length;q++){(function(ix){var el=document.getElementById("v"+ix);if(!el)return;' +
          'el.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();applyOne(ix)}})})(q)};' +
          'window.applyAll=function(btn){var vals={},n=0,bad="";' +
          'for(var i=0;i<KEYS.length;i++){var el=document.getElementById("v"+i);if(!el||el.disabled)continue;' +
          'var raw=String(el.value).trim();if(raw==="")continue;var v=Number(raw);' +
          'if(!isFinite(v)){bad="第 "+(i+1)+" 行不是数字";break}' +
          'if(v<LO||v>HI){bad="第 "+(i+1)+" 行超出允许范围 '+lo+' ~ '+hi+'";break}' +
          'if(Math.abs(v-CUR[i])>1e-9){vals[KEYS[i]]=v;n++}}' +
          'if(bad){alert(bad);return}if(!n){alert("没有修改任何数值：直接在输入框里改成你想要的价，再点这里");return}' +
          'if(!confirm("将把你填写的 "+n+" 个数值写入京东，确定？"))return;' +
          'btn.disabled=true;btn.textContent="提交中";' +
          'post({token:T,target:TG,action:"applyAll",values:vals,json:true}).then(function(j){' +
          'btn.disabled=false;btn.textContent="应用所有填写的值";' +
          'if(j&&j.success){for(var k in vals){var ix=KEYS.indexOf(k);if(ix>=0){' +
          'var b2=document.getElementById("b"+ix),v2=document.getElementById("v"+ix);' +
          'if(b2){b2.textContent="已应用";b2.className="apply done"}}}' +
          'document.getElementById("allMsg").textContent=j.message||"已写入"}' +
          'else{alert("失败："+((j&&j.message)||"未知错误"))}})' +
          '.catch(function(e){btn.disabled=false;btn.textContent="应用所有填写的值";alert("提交失败："+e.message)})};' +
          'document.getElementById("okBtn").onclick=function(){applyAll(this)};' +
          'document.getElementById("sugBtn").onclick=function(){if(confirm("将按建议值写入全部 ' + items.length + ' ' + T.unit + '，确定？"))html("confirm",this)};' +
          'document.getElementById("noBtn").onclick=function(){html("cancel",this)};' +
          'if(FOCUS>=0){try{document.getElementById("row"+FOCUS).className="hi";document.getElementById("row"+FOCUS).scrollIntoView({block:"center"});document.getElementById("v"+FOCUS).focus();document.getElementById("v"+FOCUS).select()}catch(e){}}' +
          '})()' + '</scr' + 'ipt>';
      }
      return page(T.label + T.verb, body);
    };

    if (req.method === 'GET') {
      const token = parsedUrl.query.token || '';
      const target = String(parsedUrl.query.target || '').toLowerCase();

      // 不带 token：列出全部待处理批次，给一个可在浏览器收藏的固定入口（避免从飞书跳转）
      if (!token) {
        const rowsAll = [];
        for (const k of Object.keys(TARGETS)) {
          let files = [];
          try { files = fs.readdirSync(TARGETS[k].dir).filter(f => /^pending_[a-f0-9]{12}\.json$/.test(f)); } catch (e) { files = []; }
          for (const f of files) {
            let pp;
            try { pp = JSON.parse(fs.readFileSync(path.join(TARGETS[k].dir, f), 'utf8')); } catch (e) { continue; }
            rowsAll.push({ kind: k, token: f.replace(/^pending_/, '').replace(/\.json$/, ''), p: pp });
          }
        }
        rowsAll.sort((a, b) => String(b.p.createdAt || '').localeCompare(String(a.p.createdAt || '')));
        const fmt = t => { try { return new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }); } catch (e) { return '-'; } };
        let lb = '<h1>待处理清单</h1><div class="box">本页可直接填写并应用，不会跳转。建议把这个地址加入浏览器收藏，每次打开都是最新清单：' +
          '<br><code>' + esc('http://127.0.0.1:8765/api/roi-approve') + '</code></div>';
        if (!rowsAll.length) {
          lb += '<div class="box">当前没有待处理的批次。</div>';
        } else {
          lb += '<table><thead><tr><th>类型</th><th>条目</th><th>生成时间</th><th>有效期至</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
            rowsAll.map(x => {
              const exp = new Date(x.p.expiresAt).getTime() < Date.now();
              const stx = x.p.status === 'executed' ? '已执行' : x.p.status === 'cancelled' ? '已取消'
                : x.p.status === 'running' ? '执行中' : exp ? '已过期' : '待处理';
              const n = (x.p.items || []).length;
              return '<tr><td>' + esc(TARGETS[x.kind].label) + '</td><td>' + n + TARGETS[x.kind].unit +
                '</td><td>' + esc(x.p.createdAt ? fmt(x.p.createdAt) : '-') +
                '</td><td>' + esc(fmt(x.p.expiresAt)) + '</td><td>' + stx + '</td>' +
                '<td><button type="button" class="apply" onclick="location.href=\'' + esc('/api/roi-approve?target=' + x.kind + '&token=' + x.token) + '\'">填写并应用</button></td></tr>';
            }).join('') + '</tbody></table>';
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('待处理清单', lb));
        return;
      }

      if (!validToken(token)) { res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page('无效令牌', '<h1>无效令牌</h1><p>请从飞书卡片重新打开确认链接。</p>')); return; }
      const found = findPending(token);
      if (!found || (target && found.kind !== target)) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('清单不存在', '<h1>清单不存在或已清理</h1><p>令牌：<code>' + esc(token) + '</code></p>')); return;
      }
      let p;
      try { p = JSON.parse(fs.readFileSync(found.file, 'utf8')); } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('读取失败', '<h1>读取待确认清单失败</h1><p>' + esc(e.message) + '</p>')); return;
      }
      const qAction = String(parsedUrl.query.action || '').toLowerCase();
      // 卡片按钮直连：打开即自动提交，随后显示结果
      if (qAction === 'confirm' || qAction === 'cancel' || qAction === 'item') {
        const labelTxt = qAction === 'confirm' ? '确认执行' : (qAction === 'cancel' ? '取消本次' : '处理单条');
        const extra = qAction === 'item' ? ',item:' + JSON.stringify(String(parsedUrl.query.item || '')) : '';
        const body = '<h1>' + TARGETS[found.kind].label + TARGETS[found.kind].verb + ' · ' + labelTxt + '</h1>' +
          '<div class="box" id="st">正在提交…</div><div id="out"></div>' +
          '<script>(function(){var t=' + JSON.stringify(token) + ',tg=' + JSON.stringify(found.kind) + ',a=' + JSON.stringify(qAction) + extra + ';' +
          'fetch(' + JSON.stringify('/api/roi-approve') + ',{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(Object.assign({token:t,target:tg,action:a},{item:' + (qAction === 'item' ? JSON.stringify(String(parsedUrl.query.item || '')) : 'undefined') + '}))})' +
          '.then(function(r){return r.text()}).then(function(h){document.getElementById("out").innerHTML=h;' +
          'document.getElementById("st").innerHTML="已提交，结果见下方，可关闭本页。"})' +
          '.catch(function(e){document.getElementById("st").innerHTML="提交失败："+e.message})})()</script>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page(TARGETS[found.kind].label + TARGETS[found.kind].verb + ' · ' + labelTxt, body));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderList(found.kind, p, token, String(parsedUrl.query.focus || '')));
      return;
    }

    if (req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { body = {}; }
      const token = String(body.token || '');
      const action = String(body.action || '');
      const target = String(body.target || '').toLowerCase();
      if (!validToken(token)) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ success: false, message: '无效令牌' })); return; }
      const found = findPending(token);
      if (!found || (target && found.kind !== target)) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('清单不存在', '<h1>清单不存在或已清理</h1>')); return;
      }
      const kind = found.kind;
      const T = TARGETS[kind];
      let p;
      try { p = JSON.parse(fs.readFileSync(found.file, 'utf8')); } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('读取失败', '<h1>读取失败</h1><p>' + esc(e.message) + '</p>')); return;
      }
      if (action === 'cancel') {
        p.status = 'cancelled'; p.cancelledAt = new Date().toISOString();
        fs.writeFileSync(found.file, JSON.stringify(p, null, 2), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('已取消', '<h1>已取消</h1><div class="box">令牌 <code>' + esc(token) + '</code> 未做任何写回。</div>'));
        return;
      }
      if (action !== 'confirm' && action !== 'item' && action !== 'apply' && action !== 'applyAll') {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('未知操作', '<h1>未知操作</h1><p>' + esc(action) + '</p>')); return;
      }
      const wantsJson = body.json === true;
      const replyJson = obj => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
      if (p.status === 'executed' && action === 'confirm') {
        if (wantsJson) return replyJson({ success: false, message: '该批次已执行过，未重复执行' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('状态已变更', '<h1>该批次已执行</h1><div class="box">未重复执行。</div>')); return;
      }
      if (p.status === 'cancelled') {
        if (wantsJson) return replyJson({ success: false, message: '该批次已取消' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('状态已变更', '<h1>该批次已取消</h1><div class="box">未执行任何写回。</div>')); return;
      }
      if (new Date(p.expiresAt).getTime() < Date.now()) {
        if (wantsJson) return replyJson({ success: false, message: '确认已过期（24 小时）' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('已过期', '<h1>确认已过期</h1><div class="box">请重新生成清单。</div>')); return;
      }
      const opts = { token: token, fromServer: true };
      if (action === 'item' || action === 'apply') opts.item = String(body.item || '');
      if (action === 'apply' && body.value != null && String(body.value).trim() !== '') opts.value = Number(body.value);
      if (action === 'apply' || action === 'item') opts.quiet = true;   // 单条写入不推飞书卡片，页面内回执即可
      if (action === 'applyAll') {
        const vm = body.values;
        if (!vm || typeof vm !== 'object' || Array.isArray(vm) || !Object.keys(vm).length) {
          return replyJson({ success: false, message: '没有收到要写入的数值' });
        }
        for (const k of Object.keys(vm)) {
          const n = Number(vm[k]);
          if (!isFinite(n)) return replyJson({ success: false, message: '数值不是数字：' + k + '=' + vm[k] });
        }
        opts.values = vm;
      }
      let result = null, errMsg = '';
      try {
        const mod = require(T.mod);
        result = await mod.execute(opts);
      } catch (e) { errMsg = (e && e.message) ? e.message : String(e); }
      if (errMsg) {
        try {
          const cur = JSON.parse(fs.readFileSync(found.file, 'utf8'));
          if (cur.status === 'running') { cur.status = 'pending'; fs.writeFileSync(found.file, JSON.stringify(cur, null, 2), 'utf8'); }
        } catch (_) {}
        if (wantsJson) return replyJson({ success: false, message: errMsg });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('执行失败', '<h1>' + T.label + T.verb + '执行失败</h1><div class="box">' + esc(errMsg) + '</div><p>未做任何写回，可重新从飞书卡片确认。</p>'));
        return;
      }
      const okN = result && result.ok != null ? result.ok : 0;
      const failN = result && result.fail != null ? result.fail : 0;
      const cntN = result && result.count != null ? result.count : 0;
      const msgTxt = '处理 ' + cntN + ' ' + T.unit + '｜成功 ' + okN + '｜失败 ' + failN + (result && result.msg ? '：' + result.msg : '');
      if (wantsJson) return replyJson({ success: failN === 0, ok: okN, fail: failN, count: cntN, message: msgTxt });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(page('已执行', '<h1>' + T.label + T.verb + '已执行</h1><div class="box">' +
        '处理 ' + cntN + ' ' + T.unit + ' ｜ 接口成功 <b>' + okN + '</b> ｜ 失败 ' + failN +
        (result && result.msg ? '<br>失败原因：' + esc(result.msg) : '') + '<br>结果已推送飞书，可关闭本页。</div>'));
      return;
    }
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
    return;
  }

  // 构建戳（2026-12-13）：供前端「版本守卫」判断自己跑的是不是最新 index.html。
  // 页面长时间开着不刷新会一直执行旧 JS，导致报表口径与后台不符 —— 该端点让页面能自行发现并提示刷新。
  if (pathname === '/api/build' && req.method === 'GET') {
    try {
      const st = fs.statSync(path.join(__dirname, 'index.html'));
      const d = new Date(st.mtimeMs);
      const p2 = n => String(n).padStart(2, '0');
      sendJson(res, {
        success: true,
        stamp: Math.round(st.mtimeMs),
        size: st.size,
        build: 'BUILD-' + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + '.' + p2(d.getHours()) + p2(d.getMinutes())
      });
    } catch (e) {
      sendJson(res, { success: false, message: '读取 index.html 失败: ' + e.message });
    }
    return;
  }

  // 请求耗时统计（2026-12-15 新增，仅本机可访问）：看各路由调用量、均值、P50/P95、错误数与内存
  if (pathname === '/api/metrics' && req.method === 'GET') {
    const remote = String(req.socket.remoteAddress || '');
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('仅允许本机访问');
      return;
    }
    const routes = [];
    for (const [key, b] of REQ_METRICS) {
      const sorted = b.samples.slice().sort((x, y) => x - y);
      routes.push({
        key, count: b.count, errors: b.errors,
        totalMs: Math.round(b.totalMs), avgMs: +(b.totalMs / b.count).toFixed(1),
        p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95),
        max: sorted.length ? sorted[sorted.length - 1] : 0
      });
    }
    routes.sort((a, b) => b.totalMs - a.totalMs);
    const mem = process.memoryUsage();
    sendJson(res, {
      success: true,
      uptimeSec: Math.round((Date.now() - METRICS_START) / 1000),
      memoryMB: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576), heapTotal: Math.round(mem.heapTotal / 1048576) },
      staticCacheFiles: STATIC_CACHE.size,
      auditJsonl: fs.existsSync(AUDIT_JSONL) ? fs.statSync(AUDIT_JSONL).size : 0,
      routes
    });
    return;
  }

  // 通用API代理调用
  if (pathname === '/api/call' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    const body = await readBody(req);
    let apiReq;
    try { apiReq = JSON.parse(body); }
    catch (e) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, message: '无效的请求格式' }));
      return;
    }
    // 写操作前置兜底（2026-11-27）：语义明确的字段先做区间校验，越界直接拒绝，不调用京东接口
    const _isWrite = /update|batch|add|delete/i.test(apiReq.method || '');
    if (_isWrite) {
      const _p0 = apiReq.params || {};
      const _bad0 = [];
      const _chk0 = (v, lo, hi, name) => {
        if (v === undefined || v === null || v === '') return;
        const n = Number(v);
        if (!isFinite(n) || n < lo || n > hi) _bad0.push(name + '=' + v + ' 超出允许区间 ' + lo + '~' + hi);
      };
      const _m0 = String(apiReq.method || '');
      if (/keyword.*(price|bid)|(price|bid).*keyword/i.test(_m0)) { _chk0(_p0.keywordPrice, 0.01, 100, 'keywordPrice'); _chk0(_p0.price, 0.01, 100, 'price'); }
      if (/budget/i.test(_m0)) { _chk0(_p0.dayBudget, 1, 5000000, 'dayBudget'); _chk0(_p0.budget, 1, 5000000, 'budget'); }
      if (_bad0.length) {
        appendAudit('write-rejected', { method: apiReq.method, params: _p0, roundId: apiReq.roundId || '', source: apiReq.source || 'manual', reason: _bad0.join('; ') });
        sendJson(res, { success: false, rejected: true, message: '写回被拒：' + _bad0.join('; ') });
        return;
      }
    }
    try {
      let result = await callJztAPI(apiReq.method, apiReq.params || {}, config);
      // 识别 token 过期 → 自动续期并重试一次（仅一次，避免循环）；刷新失败则原样返回错误
      if (isTokenExpired(result) && config.refreshToken && !apiReq._refreshed) {
        const rf = await refreshAccessToken(config);
        if (rf.success) {
          apiReq._refreshed = true;
          result = await callJztAPI(apiReq.method, apiReq.params || {}, config);
        }
      }
      // [DEBUG-展现量排查] 默认关闭：仅在 JD_DEBUG_DUMP=1 时落盘。
      // 2026-12-15：原实现每次命中都同步读改写整个 _debug_*.json（最大 1.49MB），阻塞事件循环；
      // 现改为 JSONL 单行追加（_debug_<kind>.jsonl），不再读旧内容、不再格式化重写。
      if (process.env.JD_DEBUG_DUMP === '1' && /campaign\.query|keyword\.list\.v2|dmpList|kuaiche\.(dmplist|group\.list|getBindCrowdList)|queryCrowdPageByParam|materialquery/i.test(apiReq.method || '')) {
        try {
          const isKw = /keyword\.list\.v2/i.test(apiReq.method || '');
          const isCr = /dmpList\.v2/i.test(apiReq.method || '');
          const fname = isKw ? '_debug_keyword_list.jsonl' : (isCr ? '_debug_dmp_list.jsonl' : '_debug_campaign_query.jsonl');
          fs.appendFileSync(path.join(__dirname, fname), JSON.stringify({ method: apiReq.method, params: apiReq.params, ts: new Date().toISOString(), result }) + '\n', 'utf8');
        } catch (e) { /* ignore */ }
      }
      // 审计：仅记录写操作（update/batch 类方法），读查询不记
      // 写操作审计（2026-11-27 补 roundId/source，可把一轮自动调整的所有写回串起来）
      if (_isWrite) {
        const errResp = (result && result.error_response) ? result.error_response : null;
        appendAudit('write', {
          method: apiReq.method,
          params: apiReq.params || {},
          success: !errResp,
          roundId: apiReq.roundId || '',
          source: apiReq.source || 'manual',
          jdError: errResp ? (errResp.zh_desc || errResp.msg || JSON.stringify(errResp)) : null
        });
      }
      sendJson(res, { success: true, data: result });
    } catch (e) {
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // ================== P0 能力层（2026-09-10 新增）==================
  // 背景：JOS「广告营销」API 审计（京东广告营销API对接清单_20260910.md）P0 项落地。
  // 三个编排路由把「单接口调用」升级为「可被脚本/定时任务复用」的能力：
  //   /api/finance-cost      消费明细对账（financeopenapi.cost.list，现金/红包/返佣三路合并）
  //   /api/discover-accounts 子账号自动发现（jzt.findAllSubPins + dl.account.list 合并比对）
  //   /api/dmp/group         DMP 人群分组（list/add/modify）
  // 取 JOS 响应信封里第一个 _responce 节点（各接口前缀不同，不能写死 key）。
  function jztResponceNode(resp) {
    if (!resp || typeof resp !== 'object') return null;
    for (const k of Object.keys(resp)) {
      const v = resp[k];
      if (v && typeof v === 'object') return v;
    }
    return null;
  }

  // ---------- P0-1 财务消费明细对账 ----------
  // 口径：financeopenapi.cost.list，金额单位为「分」，统一 /100 转元。
  // moneyType 1=现金 2=红包 3=返佣金；单次查询区间不得超过 3 个月。
  if (pathname === '/api/finance-cost' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const MONEY_LABEL = { 1: '现金', 2: '红包', 3: '返佣金' };
    const moneyTypes = (Array.isArray(p.moneyTypes) && p.moneyTypes.length) ? p.moneyTypes : [1, 2, 3];
    const beginDate = p.beginDate || p.date;
    const endDate = p.endDate || p.date || beginDate;
    if (!beginDate) {
      sendJson(res, { success: false, message: '缺少 beginDate / endDate（yyyy-MM-dd）' });
      return;
    }
    const fen2yuan = (v) => Math.round(Number(v || 0)) / 100;
    const out = {
      success: true, beginDate, endDate,
      byMoneyType: [], orders: [], byOrderType: [],
      totals: { cash: 0, redPacket: 0, rebate: 0, all: 0 },
      errors: []
    };
    for (const mt of moneyTypes) {
      const label = MONEY_LABEL[mt] || String(mt);
      try {
        const resp = await callJztAPI('jingdong.financeopenapi.cost.list', {
          beginDate, endDate, moneyType: mt, pageNo: 1, pageSize: 100
        }, config);
        const node = jztResponceNode(resp);
        const inner = node && node.data ? node.data : null;
        if (!inner || String(inner.code) !== '10010000') {
          const msg = (inner && (inner.msg || inner.errorMessage)) || '未知错误';
          out.errors.push({ moneyType: mt, label, code: inner && inner.code, msg });
          out.byMoneyType.push({ moneyType: mt, label, totalYuan: 0, count: 0, error: msg });
          continue;
        }
        const d = inner.data || {};
        const page = d.page || {};
        const rows = page.data || [];
        const totalYuan = fen2yuan(d.totalAmount);
        out.byMoneyType.push({ moneyType: mt, label, totalYuan, count: Number(page.total || rows.length) });
        if (mt === 1) out.totals.cash += totalYuan;
        else if (mt === 2) out.totals.redPacket += totalYuan;
        else if (mt === 3) out.totals.rebate += totalYuan;
        for (const r of rows) {
          out.orders.push({
            moneyType: mt, moneyLabel: label,
            orderType: r.orderType || '',
            amountYuan: fen2yuan(r.amount),
            orderNo: r.orderNo || '',
            pin: r.pin || '',
            createTime: r.createTime || ''
          });
        }
      } catch (e) {
        out.errors.push({ moneyType: mt, label, msg: e.message });
        out.byMoneyType.push({ moneyType: mt, label, totalYuan: 0, count: 0, error: e.message });
      }
    }
    out.totals.all = Math.round((out.totals.cash + out.totals.redPacket + out.totals.rebate) * 100) / 100;
    const byType = {};
    for (const o of out.orders) {
      const k = o.moneyLabel + ' · ' + (o.orderType || '未分类');
      if (!byType[k]) byType[k] = { label: k, amountYuan: 0, count: 0 };
      byType[k].amountYuan = Math.round((byType[k].amountYuan + o.amountYuan) * 100) / 100;
      byType[k].count++;
    }
    out.byOrderType = Object.values(byType).sort((a, b) => b.amountYuan - a.amountYuan);
    out.orders.sort((a, b) => String(b.createTime).localeCompare(String(a.createTime)));
    appendAudit('read', { method: 'financeopenapi.cost.list', params: { beginDate, endDate, moneyTypes }, success: out.errors.length === 0 });
    sendJson(res, out);
    return;
  }

  // ---------- P0-2 子账号自动发现 ----------
  // jzt.findAllSubPins：授权/代理/普通子账号（含 open_id_seller / xid_seller，可用于后续 accessPin 授权调用）
  // dl.account.list：商家下子账号列表（仅代理商/品牌商/POP/供应商）
  // advertise.manager.customer.list 实测「您的账号没有该系统权限，代理商账号才可以进入」→ 本店不可用，不再尝试。
  if (pathname === '/api/discover-accounts' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    const AUTH_LABEL = { 0: '普通登录(无授权关系)', 1: '普通授权', 2: '主子pin关系', 3: '代理授权' };
    const out = { success: true, sources: [], accounts: [], configured: [], errors: [] };
    // 1) jzt.findAllSubPins
    try {
      const resp = await callJztAPI('jingdong.jzt.findAllSubPins', {}, config);
      const node = jztResponceNode(resp);
      const rows = (node && node.returnType && node.returnType.data) || [];
      out.sources.push({ api: 'jingdong.jzt.findAllSubPins', count: rows.length });
      for (const r of rows) {
        out.accounts.push({
          subPin: r.subPin || '', authType: r.authType,
          authTypeLabel: AUTH_LABEL[r.authType] || String(r.authType),
          displayStatus: r.displayStatus, source: 'findAllSubPins',
          openId: r.open_id_seller || '', xid: r.xid_seller || ''
        });
      }
    } catch (e) { out.errors.push({ api: 'jingdong.jzt.findAllSubPins', msg: e.message }); }
    // 2) dl.account.list
    try {
      const resp = await callJztAPI('jingdong.dl.account.list', {}, config);
      const node = jztResponceNode(resp);
      const inner = node && node.data ? node.data : null;
      const rows = (inner && Array.isArray(inner.data)) ? inner.data : [];
      out.sources.push({ api: 'jingdong.dl.account.list', count: rows.length });
      for (const r of rows) {
        const exist = out.accounts.find(a => a.subPin === r.subPin);
        if (exist) {
          if (exist.source.indexOf('dl') < 0) exist.source += '+dl.account.list';
          if (exist.authType == null) { exist.authType = r.authType; exist.authTypeLabel = AUTH_LABEL[r.authType] || String(r.authType); }
        } else {
          out.accounts.push({
            subPin: r.subPin || '', authType: r.authType,
            authTypeLabel: AUTH_LABEL[r.authType] || String(r.authType),
            displayStatus: r.displayStatus, source: 'dl.account.list', openId: '', xid: ''
          });
        }
      }
    } catch (e) { out.errors.push({ api: 'jingdong.dl.account.list', msg: e.message }); }
    // 3) 与本地 api_config.json 已配置账号比对
    try {
      const cfg = loadConfig();
      const accs = (cfg.accounts && typeof cfg.accounts === 'object') ? cfg.accounts : {};
      out.configured = Object.keys(accs).map(id => ({
        id, name: accs[id].name || id, pin: accs[id].pin || '', current: cfg.current === id
      }));
    } catch (e) { /* ignore */ }
    for (const a of out.accounts) {
      const hit = out.configured.find(c => c.pin && c.pin === a.subPin);
      a.configured = !!hit;
      a.configuredId = hit ? hit.id : null;
    }
    out.accounts.sort((a, b) => String(a.subPin).localeCompare(String(b.subPin)));
    sendJson(res, out);
    return;
  }

  // ---------- P0-3 DMP 人群分组（list / add / modify）----------
  // group.list   ：crowdGroupType 1=京选人群 2=自建人群
  // group.add    ：crowdGroupName + crowdGroupType
  // group.modify ：crowdGroupId + crowdGroupName（改名）
  if (pathname === '/api/dmp/group' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const action = String(p.action || 'list');
    const METHOD = {
      list: 'jingdong.dmp.new.crowd.group.list',
      add: 'jingdong.dmp.new.crowd.group.add',
      modify: 'jingdong.dmp.new.crowd.group.modify'
    };
    const method = METHOD[action];
    if (!method) {
      sendJson(res, { success: false, message: 'action 仅支持 list / add / modify' });
      return;
    }
    let params = {};
    if (action === 'list') {
      params = { crowdGroupType: p.crowdGroupType != null ? p.crowdGroupType : 2 };
    } else if (action === 'add') {
      if (!p.crowdGroupName) {
        sendJson(res, { success: false, message: '缺少 crowdGroupName' });
        return;
      }
      params = { crowdGroupName: String(p.crowdGroupName), crowdGroupType: p.crowdGroupType != null ? p.crowdGroupType : 2 };
    } else {
      if (!p.crowdGroupId || !p.crowdGroupName) {
        sendJson(res, { success: false, message: '缺少 crowdGroupId / crowdGroupName' });
        return;
      }
      params = { crowdGroupId: Number(p.crowdGroupId), crowdGroupName: String(p.crowdGroupName) };
    }
    try {
      const resp = await callJztAPI(method, params, config);
      const node = jztResponceNode(resp);
      const inner = node && node.data ? node.data : node;
      const ok = !!(inner && (inner.code === 1 || String(inner.code) === '1' || inner.success === true));
      if (action !== 'list') {
        appendAudit('write', { method, params, success: ok, jdError: ok ? null : JSON.stringify(inner).slice(0, 200) });
      }
      sendJson(res, { success: ok, action, method, params, raw: inner });
    } catch (e) {
      appendAudit('write', { method, params, success: false, jdError: e.message });
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // ================== T0/T1 能力层（2026-09-10 新增）==================
  // 背景：T0（余额预警 / 出价建议）+ T1（全店推广调优 / DMP 分层 / 推荐调优）落地。
  // 探活实测结论（轮次记录见工作日志 2026-09-10）：
  //   ① 日期类字段必须 'yyyy-MM-dd HH:mm:ss' —— 传 'yyyy-MM-dd' 会触发网关 code=67
  //      （时间戳 ms 亦可）。tp.campaignList.v2 / adGroupList.v2 / adList.v2 / posPackageList.v2 均受此影响。
  //   ② tp.* 嵌套 param2 需「显式」传 pin/operator/businessFrom —— JOS 不注入嵌套 param 的系统字段。
  //   ③ DMP 系信封为 {data:{...}, system:{...}}；dmp.common.crowd.query 的 crowdTabType 放「顶层」而非 data 内。
  //   ④ skuIds 必须是纯数字数组 [100012043978] —— 传 [{skuid:...}] 会 code=67。
  //   ⑤ HaitouJosService 参数名不规则：normalCampaignList→openApiSysDto；
  //      normalItemUpdate→InputFeeVO+openApiSysDto；normalUpdateTimerange/Budget→campaignVO+openApiSysDto。
  //   ⑥ 实测不可用（勿再尝试）：queryPlatformLogByParam（「查询日志服务异常」）、
  //      queryPlatformLogOptByParam（401 denied）、HaitouJosService.normalBrandList（网关 current request is error）。

  // 抽取 JOS 响应里的业务 data（兼容 returnType 与扁平两套信封）
  //   financeopenapi：{xxx_responce:{code, request_id, data:{code:10010000, data:{...}}}}
  //   HaitouJosService / tp / DMP：{xxx_responce:{code, request_id, returnType:{code:1, data:{...}}}}
  function jztBizData(resp) {
    const node = jztResponceNode(resp);
    if (!node) return null;
    const rt = node.returnType || node;
    return rt.data !== undefined ? rt.data : rt;
  }
  // tp / rtb 系 param2：显式补全全部系统字段
  function p2Full(config, method, extra) {
    return Object.assign({
      pin: config.pin, businessFrom: config.appKey, josRemoteIp: '127.0.0.1',
      josApiName: method, operator: config.pin, authType: '0',
      requestFrom: 'JOS', accessPin: config.pin
    }, extra || {});
  }
  // 全店推广（HaitouJosService）鉴权对象
  function htSys(config, method) {
    return { authType: '0', requestFrom: 'JOS', josApiName: method, siteId: 0, tenantCode: '' };
  }

  // ---------- T0-1 余额预警：合约 / 腾讯媒体 / 内容营销 + 红包返佣充值 ----------
  if (pathname === '/api/balance-alert' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const fen2yuan = (v) => Math.round(Number(v || 0)) / 100;   // 与 cost.list 同口径：分 → 元
    const ACCOUNTS = [
      { key: 'brand', label: '合约广告', note: '品牌合约 / 品专', method: 'jingdong.financeopenapi.subproduct.brandbalance.get',
        cash: 'brandCashBalance', freeze: 'brandFreezeCashBalance' },
      { key: 'zt', label: '腾讯媒体', note: '站外腾讯系', method: 'jingdong.financeopenapi.subproduct.ztbalance.get',
        cash: 'cashBalance', rebate: 'commissionBalance', award: 'awardBalance', todayCost: 'ztTodayCost' },
      { key: 'jrw', label: '内容营销', note: '内容营销账户', method: 'jingdong.financeopenapi.subproduct.jrwbalance.get',
        cash: 'jrwCashBalance', rebate: 'jrwCommissionBalance', freeze: 'jrwFreeze', ydayCost: 'jrwYesterDayCost' }
    ];
    const out = { success: true, asOf: new Date().toISOString(), accounts: [], recharges: [], alerts: [], errors: [] };
    for (const a of ACCOUNTS) {
      try {
        const resp = await callJztAPI(a.method, { requestFrom: 'JOS', josApiName: a.method, tenantCode: '' }, config);
        const inner = jztBizData(resp);
        if (!inner || String(inner.code) !== '10010000') {
          const msg = (inner && inner.msg) || '未知错误';
          out.errors.push({ key: a.key, label: a.label, msg });
          out.accounts.push({ key: a.key, label: a.label, note: a.note, ok: false, error: msg });
          continue;
        }
        const d = inner.data || {};
        const item = {
          key: a.key, label: a.label, note: a.note, ok: true, raw: d,
          cashYuan: fen2yuan(d[a.cash]),
          freezeYuan: a.freeze ? fen2yuan(d[a.freeze]) : 0
        };
        if (a.rebate) item.rebateYuan = fen2yuan(d[a.rebate]);
        if (a.award) item.awardYuan = fen2yuan(d[a.award]);
        if (a.todayCost) item.todayCostYuan = fen2yuan(d[a.todayCost]);
        if (a.ydayCost) item.ydayCostYuan = fen2yuan(d[a.ydayCost]);
        item.availableYuan = Math.round((item.cashYuan + (item.rebateYuan || 0) + (item.awardYuan || 0)) * 100) / 100;
        out.accounts.push(item);
      } catch (e) {
        out.errors.push({ key: a.key, label: a.label, msg: e.message });
        out.accounts.push({ key: a.key, label: a.label, note: a.note, ok: false, error: e.message });
      }
    }
    // 红包 / 返佣充值记录（仅主 pin 有权限）
    const days = Number(p.days || 30);
    const endDate = p.endDate || new Date().toISOString().slice(0, 10);
    const beginDate = p.beginDate || new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    for (const r of [
      { key: 'award', label: '红包充值', method: 'jingdong.financeopenapi.account.awardrecharge.list' },
      { key: 'commission', label: '返佣充值', method: 'jingdong.financeopenapi.account.commissionrecharge.list' }
    ]) {
      try {
        const resp = await callJztAPI(r.method, {
          beginDate, endDate, page: 1, pageSize: Number(p.pageSize || 20),
          requestFrom: 'JOS', josApiName: r.method, tenantCode: ''
        }, config);
        const inner = jztBizData(resp);
        if (!inner || String(inner.code) !== '10010000') {
          const msg = (inner && inner.msg) || '未知错误';
          out.errors.push({ key: r.key, msg });
          out.recharges.push({ key: r.key, label: r.label, ok: false, error: msg, totalYuan: 0, items: [] });
          continue;
        }
        const d = inner.data || {};
        const items = (d.data || []).map(x => ({
          name: x.name || '', amountYuan: fen2yuan(x.amount), orderType: x.orderTypeName || '',
          website: x.websiteName || '', validity: x.validityPeriod || '',
          createDate: x.createDate || '', status: x.statusName || ''
        }));
        out.recharges.push({
          key: r.key, label: r.label, ok: true, beginDate, endDate,
          totalYuan: Math.round(items.reduce((s, x) => s + x.amountYuan, 0) * 100) / 100,
          total: (d.paginator && d.paginator.total) || items.length, items
        });
      } catch (e) {
        out.errors.push({ key: r.key, msg: e.message });
        out.recharges.push({ key: r.key, label: r.label, ok: false, error: e.message, totalYuan: 0, items: [] });
      }
    }
    // 可选：拉近 N 日现金消耗算日均 → 输出「可用天数」
    if (p.withBurnRate) {
      try {
        const bdays = Number(p.burnDays || 7);
        const bEnd = p.endDate || new Date().toISOString().slice(0, 10);
        const bBegin = new Date(Date.now() - bdays * 86400000).toISOString().slice(0, 10);
        const r2 = await callJztAPI('jingdong.financeopenapi.cost.list',
          { beginDate: bBegin, endDate: bEnd, moneyType: 1, pageNo: 1, pageSize: 100 }, config);
        const inner2 = jztBizData(r2);
        if (inner2 && String(inner2.code) === '10010000') {
          const totalYuan = fen2yuan((inner2.data || {}).totalAmount);
          const avgYuan = Math.round(totalYuan / bdays * 100) / 100;
          out.burnRate = { days: bdays, beginDate: bBegin, endDate: bEnd, totalYuan, avgYuan };
        } else {
          out.errors.push({ key: 'burnRate', msg: (inner2 && inner2.msg) || '未取到消耗' });
        }
      } catch (e) { out.errors.push({ key: 'burnRate', msg: e.message }); }
    }
    // 预警规则
    // ⚠️ 合约广告（品专）为合约/包月结算，其消耗不走「现金日扣费流水」，
    //    因此**不能**用全渠道现金日均去推算合约余额可用天数（会得出误导性的「0 天」）。
    //    此处对合约只做「余额水位」提示；burnRate 仅作为参考指标输出。
    for (const a of out.accounts) {
      if (!a.ok) continue;
      if (a.key === 'brand') {
        if (a.cashYuan <= 0) {
          out.alerts.push({ level: 'info', key: a.key, label: a.label,
            msg: '合约广告账户现金余额为 0（品专为合约/包月结算，此余额不反映合约额度，仅供核对）' });
        } else if (a.cashYuan < 100) {
          out.alerts.push({ level: 'warning', key: a.key, label: a.label,
            msg: '合约广告账户现金余额仅 ' + a.cashYuan + ' 元。注：品专为合约/包月结算，此余额不代表合约可用额度，建议核对合同余额' });
        }
      } else if (a.availableYuan <= 0) {
        out.alerts.push({ level: 'info', key: a.key, label: a.label, msg: a.label + '余额为 0（该渠道可能未启用）' });
      }
    }
    if (out.burnRate) out.burnRate.note = '全渠道现金日均（cost.list moneyType=1），仅作参考，不可用于推算合约余额';
    appendAudit('read', { method: 'balance-alert', params: { withBurnRate: !!p.withBurnRate }, success: out.errors.length === 0 });
    sendJson(res, out);
    return;
  }

  // ---------- T0-2 出价建议（搜索 / 推荐，投前与单元级统一入口）----------
  // jingdong.ads.dsp.rtb.adgroup.queryBidSuggest：传 skuIds（新建场景）或 adGroupId（已有单元）
  // 返回 { recommendFloorBid, recommendCeilingBid, recommend_bid, top_price_troi }
  // ---------- A4（2026-09-10）余额自动巡检状态 / 配置 ----------
  // status → 最近一次巡检结果 + 阈值配置；run → 立刻巡检一次；config → 改阈值并落盘
  if (pathname === '/api/balance-watch' && (req.method === 'POST' || req.method === 'GET')) {
    let p = {};
    if (req.method === 'POST') { try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ } }
    const action = String(p.action || 'status');
    if (action === 'run') await runBalanceWatch('manual');
    else if (action === 'config') {
      for (const k of ['enabled', 'warnYuan', 'criticalYuan', 'intervalMs']) {
        if (p[k] == null) continue;
        balanceWatch.cfg[k] = (k === 'enabled') ? !!p[k] : Number(p[k]);
      }
      if (!(balanceWatch.cfg.intervalMs >= 60 * 1000)) balanceWatch.cfg.intervalMs = 60 * 1000;
      saveBalanceWatch();
      await runBalanceWatch('config');   // 改完阈值立刻按新阈值重跑一次，避免返回旧告警
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true, action,
      cfg: balanceWatch.cfg, last: balanceWatch.last, lastRun: balanceWatch.lastRun,
      runs: balanceWatch.runs, alerts: balanceWatch.alerts, errors: balanceWatch.errors
    }));
    return;
  }

  if (pathname === '/api/bid-suggest' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const METHOD = 'jingdong.ads.dsp.rtb.adgroup.queryBidSuggest';
    const p1 = {
      businessType: Number(p.businessType || 16777216),
      automatedBiddingType: Number(p.automatedBiddingType || 8192),
      biddingTarget: Number(p.biddingTarget || 16)
    };
    if (p.adGroupId) p1.adGroupId = Number(p.adGroupId);
    if (Array.isArray(p.skuIds) && p.skuIds.length) {
      p1.skuIds = p.skuIds.map(n => Number(n)).filter(n => !isNaN(n) && n > 0).slice(0, 100);
    }
    if (p.campaignType) p1.campaignType = Number(p.campaignType);
    if (!p1.adGroupId && !(p1.skuIds && p1.skuIds.length)) {
      sendJson(res, { success: false, message: '需提供 adGroupId（已有单元）或 skuIds（新建场景）' });
      return;
    }
    try {
      const resp = await callJztAPI(METHOD, { param1: p1, param2: p2Full(config, METHOD, { platformBusinessType: 'DST_JZT' }) }, config);
      const inner = jztBizData(resp);
      const errResp = resp && resp.error_response;
      const d = inner && inner.data ? inner.data : (inner || {});
      const ok = !errResp && !!(d && d.success !== false && (d.recommend_bid != null || d.recommendFloorBid != null));
      const num = (v) => (v == null ? null : Math.round(Number(v) * 100) / 100);
      const result = {
        success: ok,
        input: p1,
        suggestYuan: num(d.recommend_bid != null ? d.recommend_bid : d.recommendBid),
        floorYuan: num(d.recommendFloorBid),
        ceilingYuan: num(d.recommendCeilingBid),
        roiCap: num(d.top_price_troi != null ? d.top_price_troi : d.topPriceTroi),
        raw: d,
        message: ok ? '' : ((inner && inner.msg) || (errResp && (errResp.zh_desc || errResp.msg)) || '未取到建议价')
      };
      appendAudit('read', { method: METHOD, params: p1, success: ok });
      sendJson(res, result);
    } catch (e) {
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // ---------- D-1 快车拓词（2026-09-10 新增）----------
  // 背景：把「拓词 → 加词」做成闭环，供大促扩词。三个推词源 + 一个批量加词接口，全部实测。
  //
  // 推词源（形态均为 {param1:{业务}, param2:{鉴权}}，已用真实单元/核心词实跑通过）：
  //   ① boot core  jingdong.ads.dsp.rtb.keyword.boot.recommend.list.v2  param1:{keyWord, adGroupId}
  //        实测「针织衫」→10 条、「牛仔裤」→85 条；字段 keyWord/pv/cvr/ctr/starCount/avgBigPrice
  //   ② sku 推词   jingdong.ads.dsp.rtb.keyword.sku.recommend.list.v2   param1:{adGroupId, skuId, devType, adKeywordTypes[]}
  //        字段同上 + sourceType；⚠️ 必须传真实 skuId（假 skuId 会返回其他商品的词）
  //   ③ shop 推词  jingdong.ads.dsp.rtb.keyword.shop.recommend.list     param1:{shopId, campaignType, orderType}
  //
  // 加词（形状已用假 adGroupId 探活确认 → 返回业务错「该单元已删除或不属于当前登录用户」，说明形状正确）：
  //   jingdong.ads.dsp.rtb.keyword.add.v2
  //   param1 = { adGroupId, keywordList:[{ keywordVO:{ keywordName, keywordPrice, type } }] }  ← keywordList ≤100
  //   type: 8 切词 / 4 短语 / 1 精确（注意与前端 matchType 1/2/3 的枚举不同）
  //
  // ⚠️ 写接口安全：/api/kc/kw-add 默认 dryRun=true（只回显 payload，不真写）；
  //    真写须同时传 dryRun:false && confirm:true。首次对新单元写入请先在京准通后台确认单元归属。
  if (pathname === '/api/kc/kw-recommend' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const action = String(p.action || 'boot');
    const RCM = {
      boot: 'jingdong.ads.dsp.rtb.keyword.boot.recommend.list.v2',
      sku: 'jingdong.ads.dsp.rtb.keyword.sku.recommend.list.v2',
      shop: 'jingdong.ads.dsp.rtb.keyword.shop.recommend.list'
    };
    const method = RCM[action];
    if (!method) {
      sendJson(res, { success: false, message: 'action 仅支持 boot / sku / shop' });
      return;
    }
    const p1 = {};
    if (action === 'boot') {
      if (!p.keyWord) {
        sendJson(res, { success: false, message: 'boot 需要 keyWord（核心词）' });
        return;
      }
      p1.keyWord = String(p.keyWord);
      if (p.adGroupId) p1.adGroupId = Number(p.adGroupId);
    } else if (action === 'sku') {
      if (!p.skuId) {
        sendJson(res, { success: false, message: 'sku 需要 skuId（真实商品 SKU）' });
        return;
      }
      p1.skuId = Number(p.skuId);
      if (p.adGroupId) p1.adGroupId = Number(p.adGroupId);
      p1.devType = Number(p.devType || 1);
      if (Array.isArray(p.adKeywordTypes) && p.adKeywordTypes.length) {
        p1.adKeywordTypes = p.adKeywordTypes.map(n => Number(n)).filter(n => n === 3 || n === 8).slice(0, 2);
      }
    } else {
      if (!p.shopId) {
        sendJson(res, { success: false, message: 'shop 需要 shopId' });
        return;
      }
      p1.shopId = Number(p.shopId);
      p1.campaignType = Number(p.campaignType || 12);
      p1.orderType = Number(p.orderType || 1);
    }
    try {
      const resp = await callJztAPI(method, { param1: p1, param2: p2Full(config, method, { platformBusinessType: 'DST_JZT' }) }, config);
      const inner = jztBizData(resp);
      const errResp = resp && resp.error_response;
      const raw = (inner && inner.data !== undefined) ? inner.data : inner;
      const arr = Array.isArray(raw) ? raw : ((raw && (raw.list || raw.datas || raw.data || raw.resultList)) || []);
      const rows = Array.isArray(arr) ? arr : [];
      const items = rows.map((x) => ({
        keyWord: x.keyWord || x.keyword || x.word || '',
        pv: x.pv != null ? Number(x.pv) : null,
        cvr: x.cvr != null ? Number(x.cvr) : null,
        ctr: x.ctr != null ? Number(x.ctr) : null,
        starCount: x.starCount != null ? Number(x.starCount) : null,
        avgBigPrice: x.avgBigPrice != null ? Number(x.avgBigPrice) : null,
        sourceType: x.sourceType != null ? Number(x.sourceType) : null
      })).filter(it => it.keyWord);
      const ok = !errResp && items.length > 0;
      appendAudit('read', { method, params: p1, success: ok });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: ok, action, method, input: p1, count: items.length, items,
        message: ok ? '' : ((inner && inner.msg) || (errResp && (errResp.zh_desc || errResp.msg)) || '未取到推词')
      }));
    } catch (e) {
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // D-1 批量加词：/api/kc/kw-add（默认 dryRun，防误写）
  if (pathname === '/api/kc/kw-add' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const method = 'jingdong.ads.dsp.rtb.keyword.add.v2';
    const adGroupId = Number(p.adGroupId);
    // 前端 matchType（1 精确 / 2 短语 / 3 广泛）→ 官方 type（1 精确 / 4 短语 / 8 切词）
    const mapType = (v) => {
      const n = Number(v);
      if (n === 1) return 1;
      if (n === 4) return 4;
      if (n === 8) return 8;
      if (n === 2) return 4;
      if (n === 3) return 8;
      return 4;
    };
    const rawList = Array.isArray(p.keywords) ? p.keywords : [];
    // ⚠️ 官方文档只列 keywordName/keywordPrice/type 三个字段，
    //    但服务端实际会校验「无线出价」：只传 keywordPrice 会报
    //    「关键词校验失败:参数无线出价信息为空异常」→ 必须同时传 keywordWlPrice。
    //    另：keywordPrice 官方注明「最多保留一位小数」，统一四舍五入到 1 位。
    const r1 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0; };
    const list = rawList.map((it) => {
      const obj = (typeof it === 'string') ? { name: it } : (it || {});
      const name = String(obj.name || obj.keyWord || obj.word || '').trim();
      if (!name) return null;
      const pc = r1(obj.price != null ? obj.price : (obj.pcBid != null ? obj.pcBid : 0));
      const wl = r1(obj.wlPrice != null ? obj.wlPrice : (obj.mobilePrice != null ? obj.mobilePrice : pc));
      const vo = { keywordName: name, keywordPrice: pc, keywordWlPrice: wl, type: mapType(obj.type != null ? obj.type : obj.matchType) };
      return vo;
    }).filter(Boolean);
    if (!adGroupId || !list.length) {
      sendJson(res, { success: false, message: '需要 adGroupId 与至少一个 keywords[{name,price,type}]' });
      return;
    }
    const badPrice = list.filter(k => !(k.keywordPrice > 0));
    if (badPrice.length) {
      sendJson(res, { success: false, message: '出价必须大于 0：' + badPrice.map(k => k.keywordName).join('、') });
      return;
    }
    if (list.length > 100) list.length = 100;
    // ⚠️ 形状定论（2026-09-10 直连网关实测）：keywordList 的元素【不要】包一层 keywordVO，
    //    直接平铺 { keywordName, keywordPrice, keywordWlPrice, type }。
    //    包 keywordVO → 「关键词校验失败:参数无线出价信息为空异常」（误导性极强：
    //    用假 adGroupId 探活会先被单元校验拦下，从而误判成形状正确）。
    const param1 = { adGroupId, keywordList: list };
    // 安全闸：默认只预览
    const dryRun = p.dryRun === false ? false : true;
    if (dryRun || p.confirm !== true) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true, dryRun: true, method, param1, count: list.length,
        message: dryRun ? '预览模式（dryRun），未写入。确认无误后传 dryRun:false + confirm:true 执行。' : '缺少 confirm:true，已拦截未写入。'
      }));
      return;
    }
    try {
      const resp = await callJztAPI(method, { param1, param2: p2Full(config, method, { platformBusinessType: 'DST_JZT' }) }, config);
      const inner = jztBizData(resp);
      const errResp = resp && resp.error_response;
      // ⚠️ rtb 写接口信封：_responce.data = Result{msg, code, success, data:'true'}
      //    不能取 inner.data 判成败（那是布尔字符串 'true'），否则真实成功会被误判为失败
      const flag = inner && inner.success != null ? String(inner.success) : '';
      const code = inner && inner.code != null ? String(inner.code) : '';
      const ok = !errResp && (flag === 'true' || code === '1');
      const msg = (inner && inner.msg) || (errResp && (errResp.zh_desc || errResp.msg)) || (ok ? '成功' : '未知错误');
      appendAudit('write', { method, params: param1, success: ok, jdError: ok ? null : String(msg).slice(0, 200) });
      sendJson(res, { success: ok, dryRun: false, method, count: list.length, written: ok ? list.length : 0, message: msg });
    } catch (e) {
      appendAudit('write', { method, params: param1, success: false, jdError: e.message });
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // D-① 配套：读回单元下关键词（用于查重 / 写入后校验 / 取词 ID）
  //   jingdong.ads.dsp.rtb.keyword.list.v2 （管理类 {data, system} 形状）
  //   data = { campaignId, startDay, endDay, clickOrOrderDay:0, clickOrOrderCaliber:0, campaignType, page, pageSize }
  //   ⚠️ 日期须到秒；该接口是「计划级」，要单元级需按 groupId 过滤
  //   返回 datas[]：id=关键词ID / keywordName / groupId / keywordPCPrice / keywordWlPrice / type / keyWordType
  if (pathname === '/api/kc/kw-list' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const campaignId = Number(p.campaignId);
    if (!campaignId) {
      sendJson(res, { success: false, message: 'kw-list 需要 campaignId' });
      return;
    }
    const day = (String(p.day || '').slice(0, 10) || new Date().toISOString().slice(0, 10));
    const sd = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day + ' 00:00:00' : day;
    const ed = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day + ' 23:59:59' : day;
    const pageSize = Math.max(10, Math.min(100, Number(p.pageSize) || 100));
    const wantGroup = Number(p.adGroupId) || 0;
    const method = 'jingdong.ads.dsp.rtb.keyword.list.v2';
    const all = [];
    let lastMsg = '';
    try {
      for (let pg = 1; pg <= 5; pg++) {
        const params = {
          data: {
            campaignId: campaignId,
            startDay: sd, endDay: ed,
            clickOrOrderDay: 0, clickOrOrderCaliber: 0,
            campaignType: Number(p.campaignType != null ? p.campaignType : 2),
            page: pg, pageSize: pageSize
          },
          system: { authType: '0', platformBusinessType: 'DST_JZT' }
        };
        const resp = await callJztAPI(method, params, config);
        const errResp = resp && resp.error_response;
        if (errResp) { lastMsg = errResp.zh_desc || errResp.msg || 'error_response'; break; }
        const inner = jztBizData(resp);
        const payload = (inner && inner.data && typeof inner.data === 'object') ? inner.data : inner;
        const rows = (payload && (payload.datas || payload.list)) || [];
        if (inner && inner.msg) lastMsg = String(inner.msg);
        if (!Array.isArray(rows) || !rows.length) break;
        rows.forEach((x) => all.push(x));
        if (rows.length < pageSize) break;
      }
    } catch (e) {
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
      return;
    }
    const items = all.filter(x => !wantGroup || Number(x.groupId) === wantGroup).map(x => ({
      id: x.id != null ? Number(x.id) : null,
      name: x.keywordName || x.keyWord || '',
      groupId: x.groupId != null ? Number(x.groupId) : null,
      campaignId: x.campaignId != null ? Number(x.campaignId) : campaignId,
      pcPrice: x.keywordPCPrice != null ? Number(x.keywordPCPrice) : null,
      wlPrice: x.keywordWlPrice != null ? Number(x.keywordWlPrice) : null,
      type: x.type != null ? Number(x.type) : null,
      keyWordType: x.keyWordType != null ? Number(x.keyWordType) : null
    })).filter(it => it.id && it.name);
    sendJson(res, { success: items.length > 0, method, count: items.length, items, message: items.length ? '' : (lastMsg || '未取到关键词') });
    return;
  }

  // D-① 配套：删除关键词（支持批量，≤100）→ 用于「撤销本次新增」/ 清理无效词
  //   jingdong.ads.dsp.rtb.keyword.delete.v2
  //   param1 = { ids:[关键词ID...], adGroupId }   ← 形状经假 id 探活定论，详见清单第八节
  //   ⚠️ 默认 dryRun=true 只回显；真删须 dryRun:false && confirm:true
  if (pathname === '/api/kc/kw-delete' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const method = 'jingdong.ads.dsp.rtb.keyword.delete.v2';
    const adGroupId = Number(p.adGroupId);
    let ids = [];
    if (Array.isArray(p.ids)) ids = p.ids.map(n => Number(n));
    else if (Array.isArray(p.keywords)) ids = p.keywords.map(k => Number(k && typeof k === 'object' ? k.id : k));
    ids = ids.filter(n => Number.isFinite(n) && n > 0);
    if (!adGroupId || !ids.length) {
      sendJson(res, { success: false, message: '需要 adGroupId 与至少一个关键词 ID（ids:[数字]）' });
      return;
    }
    if (ids.length > 100) ids.length = 100;
    // ids 必须是【裸数字数组】—— 传 {item:[...]} 会报 HV000028 JDBC 异常（2026-09-10 实测定论）
    const param1 = { ids: ids, adGroupId: adGroupId };
    const dryRun = p.dryRun === false ? false : true;
    if (dryRun || p.confirm !== true) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true, dryRun: true, method, param1, count: ids.length,
        message: dryRun ? '预览模式（dryRun），未删除。确认无误后传 dryRun:false + confirm:true 执行。' : '缺少 confirm:true，已拦截未删除。'
      }));
      return;
    }
    try {
      const resp = await callJztAPI(method, { param1: param1, param2: p2Full(config, method, { platformBusinessType: 'DST_JZT' }) }, config);
      const inner = jztBizData(resp);
      const errResp = resp && resp.error_response;
      const flag = inner && inner.success != null ? String(inner.success) : '';
      const code = inner && inner.code != null ? String(inner.code) : '';
      const ok = !errResp && (flag === 'true' || code === '1');
      const msg = (inner && inner.msg) || (errResp && (errResp.zh_desc || errResp.msg)) || (ok ? '成功' : '未知错误');
      appendAudit('write', { method: method, params: param1, success: ok, jdError: ok ? null : String(msg).slice(0, 200) });
      sendJson(res, { success: ok, dryRun: false, method: method, count: ids.length, deleted: ok ? ids.length : 0, message: msg });
    } catch (e) {
      appendAudit('write', { method: method, params: param1, success: false, jdError: e.message });
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // D-① 配套：批量修改关键词出价（PC + 无线），供 AI 调优写回使用
  //   jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2
  //   param1 = [ { id, adGroupId, campaignType, keywordPrice, keywordMobilePrice } ]
  //   ⚠️ param1 是【扁平数组】，元素不要包 keywordVO（包了会报「ID为空」）；
  //      形状已用真实词做幂等写入验证：success=true 且出价未变（2026-09-10）
  //   ⚠️ 默认 dryRun=true；真写须 dryRun:false && confirm:true
  if (pathname === '/api/kc/kw-price' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const method = 'jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2';
    const r1 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0; };
    const raw = Array.isArray(p.items) ? p.items : [];
    const items = raw.map((it) => {
      const o = it || {};
      const id = Number(o.id), adGroupId = Number(o.adGroupId);
      if (!id || !adGroupId) return null;
      const pc = r1(o.keywordPrice != null ? o.keywordPrice : o.pcBid);
      const wl = r1(o.keywordMobilePrice != null ? o.keywordMobilePrice : (o.wlBid != null ? o.wlBid : pc));
      return { id: id, adGroupId: adGroupId, campaignType: Number(o.campaignType || 2), keywordPrice: pc, keywordMobilePrice: wl };
    }).filter(Boolean);
    if (!items.length) {
      sendJson(res, { success: false, message: '需要 items:[{id, adGroupId, keywordPrice, keywordMobilePrice}]' });
      return;
    }
    const list = items.slice(0, 30);   // 官方限制：最多 30 个
    const dryRun = p.dryRun === false ? false : true;
    if (dryRun || p.confirm !== true) {
      sendJson(res, { success: true, dryRun: true, method: method, param1: list, count: list.length, message: dryRun ? '预览模式（dryRun），未写入。' : '缺少 confirm:true，已拦截未写入。' });
      return;
    }
    try {
      const resp = await callJztAPI(method, { param1: list, param2: p2Full(config, method, { platformBusinessType: 'DST_JZT' }) }, config);
      const inner = jztBizData(resp);
      const errResp = resp && resp.error_response;
      const flag = inner && inner.success != null ? String(inner.success) : '';
      const code = inner && inner.code != null ? String(inner.code) : '';
      const ok = !errResp && (flag === 'true' || code === '1');
      const msg = (inner && inner.msg) || (errResp && (errResp.zh_desc || errResp.msg)) || (ok ? '成功' : '未知错误');
      appendAudit('write', { method: method, params: list, success: ok, jdError: ok ? null : String(msg).slice(0, 200) });
      sendJson(res, { success: ok, dryRun: false, method: method, count: list.length, written: ok ? list.length : 0, message: msg });
    } catch (e) {
      appendAudit('write', { method: method, params: list, success: false, jdError: e.message });
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // ---------- T1-1 全店推广计划调优（HaitouJosService）----------
  // list           → normalCampaignList（计划 + 单元概览）
  // updateFee      → normalItemUpdate（品类维度出价：搜索/推荐/无线搜索/无线推荐）
  // updateBudget   → normalUpdateBudget（日预算 / 活动期日预算）
  // updateTimerange→ normalUpdateTimerange（24 小时折扣时段）
  if (pathname === '/api/ht/campaign' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const action = String(p.action || 'list');
    const METHOD = {
      list: 'jingdong.ads.ibg.HaitouJosService.normalCampaignList',
      // ⚠️ normalBrandList（19680）判定为服务端硬故障，已弃用，见下方 categories 分支注释
      categories: 'jingdong.ads.ibg.UniversalJosService.brandcategory.query',
      updateFee: 'jingdong.ads.ibg.HaitouJosService.normalItemUpdate',
      updateBudget: 'jingdong.ads.ibg.HaitouJosService.normalUpdateBudget',
      updateTimerange: 'jingdong.ads.ibg.HaitouJosService.normalUpdateTimerange'
    };
    const method = METHOD[action];
    if (!method) {
      sendJson(res, { success: false, message: 'action 仅支持 list / categories / updateFee / updateBudget / updateTimerange' });
      return;
    }
    // 折扣时段归一化：size 固定 24 的有序 list，代表 00:00~24:00 每小时折扣值。
    //   ⚠️ 实测：必须是【裸数字数组】[100,100,...]（24 个）。
    //      传 [{priceCoef:100}] 会报 code=67 java.lang.IllegalArgumentException；
    //      传 23 个则为业务错误「未查到有效的海投单元」→ 可见 size 校验在业务层。
    const normCoef = (arr) => {
      if (!Array.isArray(arr) || arr.length !== 24) return null;
      return arr.map(x => Number(x && x.priceCoef != null ? x.priceCoef : x));
    };
    // 海投系（HaitouJosService）日期同样要求 'yyyy-MM-dd HH:mm:ss'
    const htDay = (s, end) => {
      if (!s) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s + (end ? ' 23:59:59' : ' 00:00:00');
      return s;
    };
    const todayStr = new Date().toISOString().slice(0, 10);
    let params;
    if (action === 'list') {
      params = { openApiSysDto: htSys(config, method) };
    } else if (action === 'categories') {
      // 全店推广「品类维度」——最终走 brandcategory.query（品类报表），替代 normalBrandList
      //   ❌ normalBrandList（19680）已判死：包装名 param1+param2 正确（其他组合报网关 NPE/AIOOBE），
      //      但 10 种参数组合（日期格式/口径/排序/分页/giftFlag/platform）全部返回
      //      业务层「current request is error！」，网关 code=0 → 服务端硬故障，非参数问题。
      //   ✅ brandcategory.query 更好：直接给 skuBrandName（品类名）+ 消耗/展现/点击/ROI/CPC，
      //      且支持 campaignId 过滤（实测 全店推广计划 #611779975 近1天 → 25 个品类）。
      //   注意：本接口是 UniversalJosService 系，参数【扁平】传递，日期 yyyy-MM-dd（不带时分秒）。
      const sd2 = (p.startDay || todayStr).slice(0, 10), ed2 = (p.endDay || p.startDay || todayStr).slice(0, 10);
      const vo = {
        businessType: Number(p.businessType || 134217728), // 智能投放（原京速推）
        startDay: sd2, endDay: ed2,
        clickOrOrderDay: Number(p.clickOrOrderDay != null ? p.clickOrOrderDay : 0),
        clickOrOrderCaliber: Number(p.clickOrOrderCaliber != null ? p.clickOrOrderCaliber : 1),
        orderStatusCategory: Number(p.orderStatusCategory != null ? p.orderStatusCategory : 1),
        isDaily: !!p.isDaily, giftFlag: Number(p.giftFlag || 0),
        page: Number(p.page || 1), pageSize: Number(p.pageSize || 100),
        requestFrom: 'JOS'
      };
      if (p.campaignId) vo.campaignId = Number(p.campaignId);
      if (p.product) vo.product = String(p.product);
      params = vo; // 扁平
    } else if (action === 'updateFee') {
      if (!p.campaignId || !p.adGroupId) {
        sendJson(res, { success: false, message: '缺少 campaignId / adGroupId' });
        return;
      }
      const vo = { campaignId: Number(p.campaignId), adGroupId: Number(p.adGroupId) };
      const feeKeys = ['searchFee', 'recommendFee', 'wirelessSearchFee', 'wirelessRecommendFee'];
      const missing = feeKeys.filter(k => p[k] == null || p[k] === '');
      // ⚠️⚠️ normalItemUpdate 是【全量覆盖】接口，实测必填：biddingInfo + budgetType + 四类出价，缺一即报错：
      //    缺 biddingInfo → 「BiddingInfo不能为null」
      //    缺 budgetType  → 「参数错误 BudgetType错误」
      //    缺四类出价      → 「基础出价不能为空」
      //    官方说明：「仅仅修改目标字段值，其他字段需要保持原有值，否则其他参数也会变更」
      //    ❗ JOS 全站【没有任何接口能读回】这四类出价的当前值（已全量搜过 classification），
      //       因此本接口要求调用方显式传入完整配置，避免误把出价清空。
      if (missing.length) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false, code: 'INCOMPLETE_INPUT',
          message: '全店推广写接口为全量覆盖，必须同时提供 biddingInfo / budgetType 与四类出价（' + missing.join('、') + ' 缺失）。'
            + '注意：JOS 没有接口能读回这四类出价的当前值，请先在京准通后台「全店推广计划-编辑单元」确认后再传入。'
        }));
        return;
      }
      for (const k of feeKeys) vo[k] = String(p[k]);
      if (p.budget != null && p.budget !== '') vo.budget = String(p.budget);
      vo.budgetType = Number(p.budgetType || 1);
      if (p.specBrandCategoryJson) vo.specBrandCategoryJson = String(p.specBrandCategoryJson);
      // biddingInfo 是嵌套对象；必须整体传入（原值来自 normalCampaignList 的 adGroup.biddingInfo）
      if (p.biddingInfo && typeof p.biddingInfo === 'object') {
        const bi = {};
        for (const k of ['deliveryTarget', 'biddingType', 'biddingTarget', 'biddingControlType', 'maxClickBid', 'premiumCoef']) {
          if (p.biddingInfo[k] != null) bi[k] = Number(p.biddingInfo[k]);
        }
        if (Object.keys(bi).length) vo.biddingInfo = bi;
      }
      const dcl = normCoef(p.discountPriceCoefList);
      if (dcl) vo.discountPriceCoefList = dcl;
      params = { InputFeeVO: vo, openApiSysDto: htSys(config, method) };
    } else if (action === 'updateBudget') {
      if (!p.campaignId) {
        sendJson(res, { success: false, message: '缺少 campaignId' });
        return;
      }
      const vo = { id: Number(p.campaignId) };
      if (p.dayBudget != null) vo.dayBudget = Number(p.dayBudget);
      if (Array.isArray(p.dayBudgetSections)) vo.dayBudgetSections = p.dayBudgetSections;
      params = { campaignVO: vo, openApiSysDto: htSys(config, method) };
    } else {
      const dcl = normCoef(p.discountPriceCoefList);
      if (!p.campaignId || !dcl) {
        sendJson(res, { success: false, message: '缺少 campaignId 或 discountPriceCoefList（必须为 24 个时段的数组，元素可为数字或 {priceCoef}）' });
        return;
      }
      params = { campaignVO: { id: Number(p.campaignId), discountPriceCoefList: dcl }, openApiSysDto: htSys(config, method) };
    }
    try {
      const resp = await callJztAPI(method, params, config);
      const inner = jztBizData(resp);
      const errResp = resp && resp.error_response;
      // normalCampaignList 成功时 inner 直接是数组
      const isArr = Array.isArray(inner);
      const rows = isArr ? inner : null;
      const ok = !errResp && (isArr ? true : (function () {
        if (!inner || inner.success === false) return false;
        // 网关层错误会以 msg 形式返回「current request is error！」这类文案，但 success 字段缺失
        //   → 必须显式过滤，否则会把失败判成成功
        const m = inner.msg ? String(inner.msg) : '';
        if (/error|异常|失败|denied|invalid|not exist/i.test(m)) return false;
        // returnType.code 白名单：UniversalJosService 系成功为 "1" 或 "200"，海投系为 "1"
        const _nd = jztResponceNode(resp);
        const _rt = _nd && (_nd.returnType || _nd);
        const _c = _rt && _rt.code != null ? String(_rt.code) : null;
        if (_c !== null && ['1', '200', '0'].indexOf(_c) < 0) return false;
        return true;
      })());
      const msg = (inner && inner.msg) || (errResp && (errResp.zh_desc || errResp.msg)) || (ok ? '' : '调用失败');
      if (action !== 'list' && action !== 'categories') appendAudit('write', { method, params, success: ok, jdError: ok ? null : msg });

      if (action === 'categories') {
        // brandcategory.query 返回 { datas:[ { skuCid3, skuBrandName, skuBrandId, cost, CTR, CPC, ... } ], paginator }
        const d = (inner && inner.data) || inner || {};
        const rows2 = d.datas || d.list || (Array.isArray(d) ? d : []);
        const n = (v) => { const x = Number(v); return isNaN(x) ? null : x; };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: ok, action, method, message: msg,
          total: (d.paginator && d.paginator.items) != null ? d.paginator.items : rows2.length,
          campaigns: [{ id: p.campaignId || null, name: (rows2[0] && rows2[0].campaignName) || '' }],
          categories: rows2.map(r => ({
            cid3: r.skuCid3, brandId: r.skuBrandId,
            name: r.skuBrandName || r.campaignName || '',   // 品类名（如「Teenie Weenie-女士毛衣/针织衫」）
            cost: n(r.cost), impressions: n(r.impressions), clicks: n(r.clicks),
            ctr: n(r.CTR), cpc: n(r.CPC), cpm: n(r.CPM),
            cartCnt: n(r.totalCartCnt), orderCnt: n(r.totalOrderCnt), orderSum: n(r.totalOrderSum),
            roi: n(r.totalOrderROI), newCustomersCnt: n(r.newCustomersCnt),
            date: r.date || r.orderDate
          })),
          raw: ok ? undefined : inner
        }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: ok, action, method, message: msg,
        count: rows ? rows.length : undefined,
        campaigns: rows ? rows.map(c => ({
          id: c.id, name: c.name, status: c.status, campaignType: c.campaignType,
          currentBudget: c.currentBudget, budgetType: c.budgetType, businessType: c.businessType,
          createdTime: c.createdTime,
          adGroups: (c.adGroup || []).map(g => ({
            id: g.id, name: g.name, status: g.status, adGroupId: g.id, campaignId: g.campaignId,
            biddingInfo: g.biddingInfo || null
          }))
        })) : undefined,
        raw: ok && !isArr ? undefined : (rows ? rows.slice(0, 20) : inner)
      }));
    } catch (e) {
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // ---------- T1-2 DMP 标签体系与人群分层 ----------
  // categories → dimen.category.list（标签分类树）
  // tags       → tag.list.v1（标签库，本店 736 个）
  // crowds     → dmp.common.crowd.query（人群包，含 estimateUv/Pv）★crowdTabType 放顶层
  // estimate   → crowd.estimateCrowdNumByCrowdId（单人群预估）
  // bindings   → crowd.group.refjson（单元 ↔ 人群绑定关系）
  if (pathname === '/api/dmp/tags' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const action = String(p.action || 'categories');
    const METHOD = {
      categories: 'jingdong.dmp.new.dimen.category.list',
      tags: 'jingdong.dmp.new.tag.list.v1',
      crowds: 'jingdong.dmp.common.crowd.query',
      estimate: 'jingdong.dmp.new.crowd.estimateCrowdNumByCrowdId',
      tagEstimate: 'jingdong.dmp.new.tag.portrait.estimage',
      dmpReport: 'jingdong.ads.ibg.UniversalJosService.dmpDetail.v1',
      bindings: 'jingdong.dmp.new.crowd.group.refjson'
    };
    const method = METHOD[action];
    if (!method) {
      sendJson(res, { success: false, message: 'action 仅支持 categories / tags / crowds / estimate / bindings' });
      return;
    }
    const dmpSys = { authType: '0', requestFrom: 'JOS', pin: config.pin, businessFrom: config.appKey, josRemoteIp: '127.0.0.1' };
    let params;
    if (action === 'categories') {
      params = { requestFrom: 'JOS', josApiName: method, tenantCode: '' };
    } else if (action === 'tags') {
      params = { requestFrom: 'JOS', josApiName: method, tenantCode: '', pageIndex: Number(p.pageIndex || 1), pageSize: Number(p.pageSize || 20) };
      for (const k of ['categoryId', 'tagName', 'sortType', 'isFavorite', 'level', 'tagCategoryType']) {
        if (p[k] != null && p[k] !== '') params[k] = p[k];
      }
    } else if (action === 'crowds') {
      params = { data: { pageIndex: Number(p.pageIndex || 1), pageSize: Number(p.pageSize || 20) },
        system: dmpSys, crowdTabType: Number(p.crowdTabType || 3) };
      } else if (action === 'estimate') {
        if (!p.crowdId) {
          sendJson(res, { success: false, message: '缺少 crowdId' });
          return;
        }
        params = { crowdId: Number(p.crowdId), requestFrom: 'JOS', josApiName: method, tenantCode: '' };
      } else if (action === 'tagEstimate') {
        if (!p.tagId) {
          sendJson(res, { success: false, message: '缺少 tagId' });
          return;
        }
        // 文档(josCmsApiId=18876)必填：tagId / crowdId(默认-1) / dynamicRule(0静态/1动态)。
        // 探活实测：只传 {tagId,system} 时网关返 success:true 但 data 为空（漏传必填）；
        //   必须带 crowdId:-1 + dynamicRule:1 才返回业务 data（含 coverUserCount 人数预估）。
        // 返回结构 returnType.data = { totalUV,impPV,impUV,ctr,cvr, ageData[],sexData[],userData[],
        //   provincesData[],promotionData[],..., coverUserCount:'--' }；coverUserCount 即标签级人数预估。
        params = { tagId: Number(p.tagId), crowdId: -1, dynamicRule: 1, system: dmpSys };
      } else if (action === 'dmpReport') {
        // DMP 效果报表（人群维度 ROI 复盘）——UniversalJosService.dmpDetail.v1（flat 信封，与 brandcategory.query 同类）
        //   dmpId 可选：不传=全量人群明细汇总（即「人群列表报表」效果）；传=单个人群跨产品线投放情况
        //   必填：clickOrOrderCaliber(0点击/1订单口径) / clickOrOrderDay(转化周期) / startDay,endDay(yyyy-MM-dd) /
        //         isDaily / page / pageSize / displayType(业务线 1快车搜索2快车推荐3展位5站外6推荐)
        //   返回 filedList：cost,dmpId,dmpName,crowdType,orderROI,totalOrderCnt,totalOrderSum,cTR,clicks,impressions,
        //         totalCartCnt,direct/indirect(orderCnt/orderSum/cartCnt),businessType,campaignId,groupId,...
        const today = new Date(); today.setDate(today.getDate() - 1);
        const yStr = today.toISOString().slice(0, 10);
        const sd = (p.startDay || yStr).slice(0, 10), ed = (p.endDay || p.startDay || yStr).slice(0, 10);
        const vo = {
          clickOrOrderCaliber: Number(p.clickOrOrderCaliber != null ? p.clickOrOrderCaliber : 1),
          clickOrOrderDay: Number(p.clickOrOrderDay != null ? p.clickOrOrderDay : 0),
          startDay: sd, endDay: ed,
          isDaily: !!p.isDaily,
          page: Number(p.page || 1), pageSize: Number(p.pageSize || 200),
          displayType: String(p.displayType || '1,2,3,5,6'),
          orderStatusCategory: Number(p.orderStatusCategory != null ? p.orderStatusCategory : 1),
          businessType: Number(p.businessType != null ? p.businessType : -1),
          requestFrom: 'JOS'
        };
        if (p.dmpId) vo.dmpId = Number(p.dmpId);
        if (p.product) vo.product = String(p.product);
        params = vo;
      } else {
      if (!p.crowdId) {
        sendJson(res, { success: false, message: '缺少 crowdId' });
        return;
      }
      params = { crowdId: Number(p.crowdId), crowdBusinessRef: Number(p.crowdBusinessRef || 5),
        tenantCode: '', siteId: 0, requestFrom: 'JOS', josApiName: method };
    }
    try {
      let resp = null, inner;
      if (action === 'dmpReport') {
        // dmpDetail.v1 自动翻页拉全量人群效果（paginator.items 可能远大于单页 pageSize，实测 940 行）
        const all = [];
        let pg = Number(p.page || 1);
        const maxPages = 30;
        while (pg <= maxPages) {
          const pvo = Object.assign({}, params, { page: pg });
          const r = await callJztAPI(method, pvo, config);
          const ri = jztBizData(r);
          const errR = r && r.error_response;
          if (errR || !ri || ri.success === false) { if (pg === Number(p.page || 1)) resp = r; break; }
          const dd = (ri && ri.data) || ri || {};
          const arr = Array.isArray(dd.datas) ? dd.datas : (Array.isArray(dd.items) ? dd.items : []);
          all.push.apply(all, arr);
          const tot = dd.paginator && dd.paginator.items != null ? dd.paginator.items : null;
          const ps = Number(dd.itemsPerPage || params.pageSize || 200);
          if (!tot || all.length >= tot || arr.length < ps) break;
          pg++;
          await new Promise(res => setTimeout(res, 200));
        }
        inner = { datas: all, paginator: { items: all.length } };
      } else {
        resp = await callJztAPI(method, params, config);
        inner = jztBizData(resp);
      }
      const errResp = resp && resp.error_response;
      const ok = !errResp && !!(inner && inner.success !== false);
      const msg = (inner && inner.msg) || (errResp && (errResp.zh_desc || errResp.msg)) || (ok ? '' : '调用失败');
      const d = (inner && inner.data) || inner || {};
      const out = { success: ok, action, method, message: msg, raw: ok ? undefined : inner };
      if (action === 'categories') out.categories = Array.isArray(d) ? d : (d.data || []);
      else if (action === 'tags') {
        const tp = d.tagPageInfo || {};
        out.total = tp.count; out.pageIndex = tp.pageIndex; out.pageTotal = tp.pageTotal;
        out.tags = (tp.data || []).map(t => ({
          tagId: t.tagId, tagName: t.tagName, tagDesc: t.tagDesc,
          filterDemo: t.filterDemo, industryHot: t.industryHot, tagType: t.tagType
        }));
      } else if (action === 'crowds') {
        const list = d.data || d.datas || d.list || [];
        out.total = d.count; out.pageIndex = d.pageIndex; out.pageTotal = d.pageTotal;
        out.crowds = (Array.isArray(list) ? list : []).map(c => ({
          crowdId: c.crowdId, crowdName: c.crowdName, crowdType: c.crowdType,
          scene: c.senceFirstCategory, estimateUv: c.estimateUv, estimatePv: c.estimatePv,
          keywords: c.crowdKeyWordDesc || [], desc: c.senceCrowdDesc || '', expiredTime: c.expiredTime
        }));
      } else {
        out.result = d;
        if (action === 'tagEstimate') {
          // coverUserCount 即标签级人数预估（'--' 表示无可用覆盖量）
          out.coverUserCount = (d && (d.coverUserCount != null ? d.coverUserCount : undefined));
          out.portrait = {
            totalUV: d && d.totalUV, ctr: d && d.ctr, cvr: d && d.cvr,
            age: d && d.ageData, sex: d && d.sexData, region: d && d.provincesData,
            promo: d && d.promotionData
          };
        } else if (action === 'dmpReport') {
          // dmpDetail.v1 返回：顶层 { datas:[每行人群效果], paginator }；无顶层聚合，整体汇总从 rows 累加
          const pick = (o, k) => { const x = Number(o && o[k]); return isNaN(x) ? null : x; };
          const rowsRaw = Array.isArray(d.datas) ? d.datas
            : Array.isArray(d.items) ? d.items
            : (Array.isArray(d) ? d : []);
          const rows = rowsRaw.map(r => ({
            dmpId: r.dmpId, dmpName: r.dmpName,
            crowdType: r.crowdType, crowdTypeLabel: r.crowdTypeLabel,
            businessType: r.businessType, businessTypeLabel: r.businessTypeLabel,
            campaignId: r.campaignId, campaignName: r.campaignName,
            groupId: r.groupId, groupName: r.groupName,
            cost: pick(r, 'cost'), impressions: pick(r, 'impressions'), clicks: pick(r, 'clicks'),
            ctr: pick(r, 'cTR'), cpc: pick(r, 'cPC'),
            orderROI: pick(r, 'orderROI'),
            directOrderCnt: pick(r, 'directOrderCnt'), indirectOrderCnt: pick(r, 'indirectOrderCnt'),
            totalOrderCnt: pick(r, 'totalOrderCnt'),
            directOrderSum: pick(r, 'directOrderSum'), indirectOrderSum: pick(r, 'indirectOrderSum'),
            totalOrderSum: pick(r, 'totalOrderSum'),
            directCartCnt: pick(r, 'directCartCnt'), indirectCartCnt: pick(r, 'indirectCartCnt'),
            totalCartCnt: pick(r, 'totalCartCnt'),
            orderCVS: pick(r, 'orderCVS'), timeLabel: r.timeLabel
          }));
          const sumK = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
          const totCost = sumK('cost'), totImpr = sumK('impressions'), totClk = sumK('clicks');
          const totOrderSum = sumK('totalOrderSum'), totOrderCnt = sumK('totalOrderCnt'), totCart = sumK('totalCartCnt');
          out.summary = {
            cost: totCost, impressions: totImpr, clicks: totClk,
            ctr: totImpr ? +(totClk / totImpr * 100).toFixed(2) : null,
            cpc: totClk ? +(totCost / totClk).toFixed(2) : null,
            orderROI: totCost ? +(totOrderSum / totCost).toFixed(4) : null,
            totalOrderCnt: totOrderCnt, totalOrderSum: totOrderSum, totalCartCnt: totCart
          };
          out.rows = rows;
          out.total = rows.length;
          out._envelope = { topKeys: Object.keys(d || {}).slice(0, 40) };
        }
      }
      appendAudit('read', { method, params, success: ok });
      sendJson(res, out);
    } catch (e) {
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // ---------- T1-3 推荐广告单元调优 ----------
  // list          → tp.adGroupList.v2（单元列表，含出价/溢价/消耗）
  // detail        → tp.getAdGroup.v2（单元详情 + 创意/SKU）
  // updateFee     → tp.updateFee.v2（基础出价 / tcpa 出价 / 溢价系数）
  // posPackages   → tp.posPackageList.v2（流量包 + 溢价系数/开关）
  // updatePosCoef → tp.batchUpdatePosPackageCoef（流量包溢价批量改）
  if (pathname === '/api/tp/adgroup' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const action = String(p.action || 'list');
    const METHOD = {
      list: 'jingdong.ads.dsp.rtb.tp.adGroupList.v2',
      detail: 'jingdong.ads.dsp.rtb.tp.getAdGroup.v2',
      updateFee: 'jingdong.ads.dsp.rtb.tp.updateFee.v2',
      posPackages: 'jingdong.ads.dsp.rtb.tp.posPackageList.v2',
      updatePosCoef: 'jingdong.ads.dsp.rtb.tp.batchUpdatePosPackageCoef'
    };
    const method = METHOD[action];
    if (!method) {
      sendJson(res, { success: false, message: 'action 仅支持 list / detail / updateFee / posPackages / updatePosCoef' });
      return;
    }
    // 日期必须是 'yyyy-MM-dd HH:mm:ss'（'yyyy-MM-dd' 会 code=67）
    const fmtDay = (s, end) => {
      if (!s) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s + (end ? ' 23:59:59' : ' 00:00:00');
      return s;
    };
    const today = new Date().toISOString().slice(0, 10);
    const sd = fmtDay(p.startDay || today, false), ed = fmtDay(p.endDay || p.startDay || today, true);
    let params;
    if (action === 'list' || action === 'posPackages') {
      const vo = {
        clickOrOrderDay: Number(p.clickOrOrderDay || 15),
        clickOrOrderCaliber: Number(p.clickOrOrderCaliber != null ? p.clickOrOrderCaliber : 1),
        giftFlag: Number(p.giftFlag || 0),
        page: Number(p.page || 1), pageSize: Number(p.pageSize || 20),
        startDay: sd, endDay: ed
      };
      if (p.orderStatusCategory != null) vo.orderStatusCategory = Number(p.orderStatusCategory);
      if (p.campaignType) vo.campaignType = Number(p.campaignType);
      if (p.campaignId) vo.campaignId = Number(p.campaignId);
      if (action === 'posPackages' && p.groupId) vo.groupId = Number(p.groupId);
      if (p.nameLike) vo.nameLike = String(p.nameLike);
      params = { param1: vo, param2: p2Full(config, method, { platformBusinessType: 'DST_JZT' }) };
    } else if (action === 'detail') {
      if (!p.adGroupId) {
        sendJson(res, { success: false, message: '缺少 adGroupId' });
        return;
      }
      params = { param1: { id: Number(p.adGroupId) }, param2: p2Full(config, method, { platformBusinessType: 'DST_JZT' }) };
    } else if (action === 'updateFee') {
      if (!p.adGroupId) {
        sendJson(res, { success: false, message: '缺少 adGroupId' });
        return;
      }
      const vo = { id: Number(p.adGroupId) };
      for (const k of ['feeDecimal', 'recommendTcpaBid', 'premiumCoef', 'deliveryTarget', 'recommendAutomatedBiddingType']) {
        if (p[k] != null && p[k] !== '') vo[k] = Number(p[k]);
      }
      params = { param1: vo, param2: p2Full(config, method, { platformBusinessType: 'DST_JZT' }) };
    } else {
      // batchUpdatePosPackageCoef（josCmsApiId 15940）
      // ⚠️⚠️ 实测形状：参数【顶层扁平】，**没有** posPackageVO 包装！
      //    正确：{ ids:[流量包id...], coef:溢价系数, adGroupId:单元id, paramExt:{系统字段} }
      //    错误：{ posPackageVO:{...}, paramExt:{...} } → code=61「coef-The parameter cannot be empty」
      //          （服务端在顶层找 coef，包一层就找不到了；而且不管里面怎么写都报同一个错）
      //    ids 最多 30 个；coef 为百分比数值（20 = 20%）。实测写入成功返回 code=1 success=true。
      const ids = Array.isArray(p.ids) ? p.ids.map(x => Number(Array.isArray(x) ? x[0] : (x && x.id != null ? x.id : x))).filter(n => n > 0)
        : (Array.isArray(p.list) ? p.list.map(x => Number(x && x.id != null ? x.id : x)).filter(n => n > 0)
          : (p.id != null ? [Number(p.id)] : []));
      const coef = (p.coef != null && p.coef !== '') ? Number(p.coef)
        : (Array.isArray(p.list) && p.list[0] && p.list[0].coef != null ? Number(p.list[0].coef) : null);
      const groupId = p.adGroupId != null ? Number(p.adGroupId) : null;
      if (!ids.length || coef == null || !groupId) {
        sendJson(res, { success: false, message: '缺少 ids（流量包id数组）/ coef（溢价系数）/ adGroupId（单元id）' });
        return;
      }
      params = { ids: ids, coef: coef, adGroupId: groupId,
        paramExt: p2Full(config, method, { platformBusinessType: 'DST_JZT' }) };
    }
    try {
      const resp = await callJztAPI(method, params, config);
      const inner = jztBizData(resp);
      const errResp = resp && resp.error_response;
      const ok = !errResp && !!(inner && inner.success !== false);
      const msg = (inner && inner.msg) || (errResp && (errResp.zh_desc || errResp.msg)) || (ok ? '' : '调用失败');
      if (action.indexOf('update') === 0) appendAudit('write', { method, params, success: ok, jdError: ok ? null : msg });
      const d = (inner && inner.data) || inner || {};
      const out = { success: ok, action, method, message: msg, raw: ok ? undefined : inner };
      if (action === 'list') {
        const rows = d.datas || [];
        out.total = d.paginator && d.paginator.items;
        out.units = rows.map(u => ({
          adGroupId: u.groupId, name: u.groupName, campaignId: u.campaignId, campaignType: u.campaignType,
          status: u.status, feeYuan: u.feeDecimal,
          // 溢价系数在 retrievalType2 内（顶层无此字段）
          premiumCoef: (u.retrievalType2 && u.retrievalType2.premiumCoef != null) ? u.retrievalType2.premiumCoef : (u.premiumCoef != null ? u.premiumCoef : null),
          automatedBiddingType: u.automatedBiddingType, deliveryControlType: u.biddingControlType,
          deliveryTarget: u.deliveryTarget,
          metrics: u.retrievalType2 ? {
            cost: u.retrievalType2.cost, ctr: u.retrievalType2.CTR, cpm: u.retrievalType2.CPM,
            orderCnt: u.retrievalType2.totalOrderCnt, orderSum: u.retrievalType2.totalOrderSum,
            roi: u.retrievalType2.totalOrderROI, cartCnt: u.retrievalType2.totalCartCnt
          } : null
        }));
      } else if (action === 'posPackages') {
        const rows = d.datas || [];
        out.total = d.paginator && d.paginator.items;
        out.packages = rows.map(x => ({
          id: x.id, adGroupId: x.groupId, campaignId: x.campaignId, name: x.name || x.packageName,
          coef: x.coef, enable: x.enable, campaignType: x.campaignType,
          metrics: { cost: x.cost, ctr: x.CTR, orderSum: x.totalOrderSum, roi: x.totalOrderROI }
        }));
      } else if (action === 'detail') {
        out.unit = d;
      } else {
        out.result = d;
      }
      sendJson(res, out);
    } catch (e) {
      sendJson(res, { success: false, message: 'API调用失败: ' + e.message });
    }
    return;
  }

  // ---------- T1-② DMP 人群溢价写回（修复信封：原 Writer.updateCrowds 用错 DMP 系 {data,system} 信封）----------
  // JOS 文档(josCmsApiId=18838)定论：jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2
  //   信封 = { param1: java.util.List<dmpVO>(≤10), param2: p2Full }
  //   dmpVO = { adGroupId, adGroupPrice(溢价系数%, 范围10%-1000000%), ids:[人群id...] }
  //   ⚠️ 必须传【数组】param1:[dmpVO,...]（单对象 param1:g → code:0/success:false）；adGroupPrice 下限 10% → 后端 clamp ≥10
  //   适用业务线：推荐系(tuijian)；快车系人群须走 kuaiche 系改价接口（本期未接，前端按 channel 拦截提示）
  if (pathname === '/api/tp/dmp-price' && req.method === 'POST') {
    const config = resolveConfig();
    if (!config.appKey || !config.appSecret) {
      sendJson(res, { success: false, message: '请先配置API凭证' });
      return;
    }
    let p = {};
    try { p = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* ignore */ }
    const items = Array.isArray(p.items) ? p.items : [];
    const dryRun = p.dryRun !== false;
    const confirm = p.confirm === true;
    if (!items.length) {
      sendJson(res, { success: false, message: 'items 为空' });
      return;
    }
    const groups = {};
    for (const it of items) {
      const adGroupId = Number(it.adGroupId);
      if (!adGroupId) continue;
      let price = Number(it.premium != null ? it.premium : it.adGroupPrice);
      if (!(price >= 10)) price = 10;
      if (price > 1000000) price = 1000000;
      const key = adGroupId + '_' + price;
      if (!groups[key]) groups[key] = { adGroupId, adGroupPrice: price, ids: [] };
      const cid = Number(it.id != null ? it.id : it.crowdId);
      if (cid) groups[key].ids.push(cid);
    }
    const list = Object.values(groups).filter(g => g.ids.length);
    if (!list.length) {
      sendJson(res, { success: false, message: '无有效人群项（缺少 adGroupId / id）' });
      return;
    }
    if (dryRun || !confirm) {
      sendJson(res, { success: true, dryRun: true, method: 'jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2', count: items.length, groups: list, message: dryRun ? '预览模式（dryRun），未写入。' : '缺少 confirm:true，已拦截未写入。' });
      return;
    }
    const METHOD = 'jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2';
    // JOS 文档(josCmsApiId=18838)：param1 = java.util.List<dmpVO>（最多10个），每个 dmpVO={adGroupId,adGroupPrice,ids}
    //   → 必须传【数组】，单对象会 code:0/success:false（此前 param1:g 单对象为错，已改为数组）
    //   按 10 个一组切片批量提交（param2 用 p2Full 完整系统字段）
    let okAll = true, changed = 0, lastErr = null, calls = 0;
    const CH = 10;
    for (let i = 0; i < list.length; i += CH) {
      const chunk = list.slice(i, i + CH);
      try {
        const resp = await callJztAPI(METHOD, { param1: chunk, param2: p2Full(config, METHOD, { platformBusinessType: 'DST_JZT' }) }, config);
        const inner = jztBizData(resp);
        const ok = !!(inner && inner.success !== false && (inner.code === 1 || String(inner.code) === '1' || inner.success === true || (inner.data && inner.data.success !== false)));
        if (!ok) { okAll = false; lastErr = (inner && (inner.msg || (inner.data && inner.data.msg) || inner.code)) || '未知错误'; }
        else changed += chunk.length;
      } catch (e) { okAll = false; lastErr = e.message; }
      calls++;
      if (i + CH < list.length) await new Promise(r => setTimeout(r, 300));
    }
    appendAudit('write', { method: METHOD, count: items.length, success: okAll, jdError: okAll ? null : String(lastErr).slice(0, 200) });
    sendJson(res, { success: okAll, method: METHOD, count: items.length, changed, calls, message: okAll ? ('成功改价 ' + changed + ' 组（' + calls + ' 次提交）') : ('失败：' + lastErr) });
    return;
  }

  // ========== Access Token 主动刷新 ==========
  if (pathname === '/api/refresh-token' && req.method === 'POST') {
    const config = resolveConfig();
    const rf = await refreshAccessToken(config);
    sendJson(res, rf);
    return;
  }

  // ========== Excel/CSV 上传解析（全AI流程·数据接入）==========
  if (pathname === '/api/parse-upload' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '无效请求' })); return; }
    if (!body || !body.b64) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '缺少文件数据' })); return; }
    try {
      const xlsx = require('xlsx');
      const buf = Buffer.from(String(body.b64), 'base64');
      const wb = xlsx.read(buf, { type: 'buffer' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const matrix = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
      const rows = matrix.filter(r => r.some(c => String(c).trim() !== ''));
      appendAudit('upload', {
        fileName: body.fileName || '',
        sheetName: wb.SheetNames[0],
        rowCount: rows.length
      });
      sendJson(res, { success: true, fileName: body.fileName || '', sheetName: wb.SheetNames[0], rows });
    } catch (e) {
      sendJson(res, { success: false, message: '解析失败: ' + e.message });
    }
    return;
  }

  // ========== 解析全店商品.xlsx（SKU→货号 映射，供 SKU 页类目/货季统计）==========
  if (pathname === '/api/parse-product-map' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '无效请求' })); return; }
    if (!body || !body.b64) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '缺少文件数据' })); return; }
    const _scopeCfg = loadConfig();
    const _scopeId = currentAccountId(_scopeCfg);
    const _scopeName = currentAccountName(_scopeCfg);
    try {
      const xlsx = require('xlsx');
      const buf = Buffer.from(String(body.b64), 'base64');
      const wb = xlsx.read(buf, { type: 'buffer' });
      // 京东导出的「全店商品.xlsx」第一个 sheet 经常是透视表（只有 商品编码 + 求和项:库存），
      // 真实明细在后面的 sheet。2026-11-27 就是因为只认第一个 sheet 而报「未识别到 SKU/货号」。
      const picked = pickDataSheet(wb, xlsx);
      if (!picked) {
        sendJson(res, { success: false, saved: false, message: '工作簿里没有可解析的数据表' });
        return;
      }
      const rows = picked.rows;
      const sheetName = picked.name;
      const head = (rows[0] || []).map(c => String(c).trim());
      const pick = (keys, def) => { const i = head.findIndex(h => keys.some(k => h.toLowerCase().includes(k.toLowerCase()))); return i >= 0 ? i : def; };
      // 默认列参照周报 config：SKU=第3列(C)、货号=第8列(H)、类目=第6列(F)；优先按表头关键字识别
      const skuCol = pick(['sku', '商品id', '商品编号', '京东商品', '货品id', 'skuid'], 2);
      const hhCol = pick(['货号', '款号', '货品编号', '款'], 7);
      // 类目列：优先显式"末级/四级"关键字（京东导出最细分类）；否则取最后一个含"类目/分类"的列
      // 注意：不能先匹配"三级分类"，否则会漏掉同表更细的"四级京东分类"列（如「近30天新品.xlsx」）
      let catCol = pick(['末级类目', '叶子类目', '四级分类', '四级类目', '四级京东分类', '三级类目'], -1);
      if (catCol < 0) {
        let last = -1;
        head.forEach((h, i) => { if (h.indexOf('类目') >= 0 || h.indexOf('分类') >= 0) last = i; });
        catCol = last >= 0 ? last : 5;
      }
      // 三级京东分类列（全店商品.xlsx 标准列）：SKU 页「类目分布」以此为准（京东后台口径，已按款型聚合）
      const cat3Col = pick(['三级京东分类', '三级类目', '三级分类'], -1);
      const map = {}; const catCodeMap = {}; const catNameCount = {}; let matched = 0; let cat3Hit = 0;
      for (let r = 1; r < rows.length; r++) {
        const sku = String(rows[r][skuCol] || '').trim();
        const hh = String(rows[r][hhCol] || '').trim();
        if (!sku || !hh) continue;
        const cat = String(rows[r][catCol] || '').trim();
        const cat3 = cat3Col >= 0 ? String(rows[r][cat3Col] || '').trim() : '';
        const catCode = hh.length >= 4 ? hh.substring(2, 4) : '';
        map[sku] = cat3 ? { huoHao: hh, cat, cat3 } : { huoHao: hh, cat };
        if (cat3) cat3Hit++;
        if (catCode && cat) {
          catNameCount[catCode] = catNameCount[catCode] || {};
          catNameCount[catCode][cat] = (catNameCount[catCode][cat] || 0) + 1;
        }
        matched++;
      }
      Object.keys(catNameCount).forEach(cc => {
        const entries = Object.entries(catNameCount[cc]).sort((a, b) => b[1] - a[1]);
        catCodeMap[cc] = entries[0][0];
      });
      appendAudit('product-map', { fileName: body.fileName || '', sheetName, total: rows.length - 1, matched, cat3Hit, skuCol, hhCol, accountId: _scopeId || '', accountName: _scopeName });
      // 防误伤：整表 0 命中说明列名没对上（换了个表/表头变了），此时写盘会把已有几千条映射清空。
      // 2026-11-27 实际发生过一次（全店商品.xlsx → matched=0 → 映射被写成 {}），所以这里直接拒写。
      if (matched === 0 && rows.length > 1) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, total: rows.length - 1, matched: 0, saved: false,
          message: '未识别到任何 SKU/货号（工作表「' + sheetName + '」表头不匹配），已放弃写入以免覆盖现有映射。请确认上传的是「全店商品.xlsx」，且明细表里有 SKU / 商品货号 列（SKU列识别到第 ' + skuCol + ' 列、货号列第 ' + hhCol + ' 列）。' }));
        return;
      }
      const meta = { fileName: body.fileName || '', sheetName, total: rows.length - 1, matched, skuCol, hhCol, catCol, cat3Col, cat3ColName: cat3Col >= 0 ? (head[cat3Col] || '') : '', cat3Hit, at: new Date().toLocaleString('zh-CN'), accountId: _scopeId || '', accountName: _scopeName };
      writeProductMap(map, meta, catCodeMap, _scopeId);
      const catSample = Object.values(catCodeMap).slice(0, 8).join('、');
      sendJson(res, { success: true, fileName: body.fileName || '', sheetName, total: rows.length - 1, matched, cat3Hit, skuCol, hhCol, catCol, cat3Col, catColName: head[catCol] || '', cat3ColName: cat3Col >= 0 ? (head[cat3Col] || '') : '', catSample, saved: true, catCodeMap, map, accountId: _scopeId || '', accountName: _scopeName });
    } catch (e) {
      sendJson(res, { success: false, message: '解析失败: ' + e.message });
    }
    return;
  }

  // ========== 加载 SKU 货号映射（服务端持久化，避免 localStorage 超限；按当前账号隔离）==========
  if (pathname === '/api/load-product-map' && req.method === 'POST') {
    const _scopeCfg = loadConfig();
    const _scopeId = currentAccountId(_scopeCfg);
    const { map, meta, catCodeMap } = readProductMap(_scopeId);
    sendJson(res, { success: true, map, meta, catCodeMap, accountId: _scopeId || '', accountName: currentAccountName(_scopeCfg) });
    return;
  }

  // ========== 保存 SKU 货号映射（写当前账号专属文件）==========
  if (pathname === '/api/save-product-map' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '无效请求' })); return; }
    const _scopeId = currentAccountId();
    // 同上：客户端把空映射发回来（页面初始化态/上传失败态）时不覆盖已有数据。
    const newCount = body.map ? Object.keys(body.map).length : 0;
    if (newCount === 0) {
      const cur = readProductMap(_scopeId);
      const curCount = cur.map ? Object.keys(cur.map).length : 0;
      if (curCount > 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, saved: false, kept: curCount, accountId: _scopeId || '',
          message: '收到空映射（0 条），已保留现有 ' + curCount + ' 条，不予覆盖。' }));
        return;
      }
    }
    writeProductMap(body.map, body.meta, body.catCodeMap, _scopeId);
    sendJson(res, { success: true, accountId: _scopeId || '' });
    return;
  }

  // ========== 扫描周报/月报文件夹（全AI流程·文件夹读取）==========
  // 从 周报/ 月报 两个子目录读取所有 Excel，解析为 rows 并推断周期
  function inferPeriod(type, fileName, mtime) {
    const y0 = new Date().getFullYear();
    if (type === 'week') {
      let m = /(\d{4})[-_. ]*W(\d{1,2})/i.exec(fileName);
      if (m) { const y = +m[1], w = +m[2]; return { key: y + '-W' + String(w).padStart(2, '0'), sortKey: y * 52 + w }; }
      m = /\bW?(\d{1,2})\b/i.exec(fileName);
      if (m) { const w = +m[1]; return { key: y0 + '-W' + String(w).padStart(2, '0'), sortKey: y0 * 52 + w }; }
    } else {
      let m = /(\d{4})[-_. ]?(\d{2})/.exec(fileName);
      if (m) { const y = +m[1], mo = +m[2]; return { key: y + '-' + String(mo).padStart(2, '0'), sortKey: y * 12 + mo }; }
      m = /\b(\d{2})\b/.exec(fileName);
      if (m) { const mo = +m[1]; return { key: y0 + '-' + String(mo).padStart(2, '0'), sortKey: y0 * 12 + mo }; }
    }
    const d = mtime || new Date();
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return { key, sortKey: d.getTime() };
  }

  if (pathname === '/api/scan-folder' && req.method === 'POST') {
    try {
      const baseDir = __dirname;
      const xlsx = require('xlsx');
      const folders = [{ type: 'week', name: '周报' }, { type: 'month', name: '月报' }];
      const files = [];
      const folderInfo = {};
      // 将渠道分析 sheet 抽取为可读叙事文本（供大模型做定性分析）
      const sheetToText = (ws) => {
        const matrix = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
        return matrix
          .map(r => r.map(c => String(c == null ? '' : c).trim()).filter(Boolean).join(' '))
          .filter(Boolean)
          .join('\n');
      };
      // 是否包含可映射的指标表头（结构化数据判定）
      const hasMetricHeaders = (rows) => {
        const head = (rows[0] || []).map(c => String(c).trim()).join(' ');
        return /计划名|花费|roi|加购|点击|展现|订单/.test(head);
      };
      for (const fld of folders) {
        const dir = path.join(baseDir, fld.name);
        let entries = [];
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          entries = fs.readdirSync(dir).filter(fn => /\.(xlsx|xls)$/i.test(fn) && !fn.startsWith('~$'));
        } catch (e) { entries = []; }
        folderInfo[fld.type] = { path: dir, exists: fs.existsSync(dir), count: entries.length };
        for (const fn of entries) {
          const full = path.join(dir, fn);
          try {
            const buf = fs.readFileSync(full);
            const wb = xlsx.read(buf, { type: 'buffer' });
            // 优先读取「渠道分析」sheet，没有则用第一个
            const sheetName = wb.SheetNames.find(n => n.indexOf('渠道分析') >= 0) || wb.SheetNames[0];
            const sheet = wb.Sheets[sheetName];
            const matrix = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
            const rows = matrix.filter(r => r.some(c => String(c == null ? '' : c).trim() !== ''));
            const text = sheetToText(sheet);
            const mtime = fs.statSync(full).mtime;
            const period = inferPeriod(fld.type, fn, mtime);
            const isNarrative = !hasMetricHeaders(rows);
            files.push({
              fileName: fn, periodType: fld.type, periodKey: period.key, sortKey: period.sortKey,
              sheetName, rowCount: rows.length, rows,
              text: text.slice(0, 6000),   // 渠道分析叙事文本（截断防止过载）
              isNarrative
            });
          } catch (e) {
            // 跳过无法解析的文件，但继续处理其它文件
          }
        }
      }
      files.sort((a, b) => a.sortKey - b.sortKey);
      appendAudit('upload', { folderScan: true, weekCount: folderInfo.week.count, monthCount: folderInfo.month.count, files: files.map(f => f.fileName) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        folderInfo,
        files: files.map(f => ({ fileName: f.fileName, periodType: f.periodType, periodKey: f.periodKey, sortKey: f.sortKey, sheetName: f.sheetName, rowCount: f.rowCount, rows: f.rows, text: f.text, isNarrative: f.isNarrative }))
      }));
    } catch (e) {
      sendJson(res, { success: false, message: '扫描失败: ' + e.message });
    }
    return;
  }

  // ========== 扫描「明细」文件夹（计划级明细：关键词/人群/SKU 报表合并）==========
  // 读取 明细/ 下所有 csv/xlsx，按表头自动识别三类报表，按 推广计划+计划ID 合并成
  // 一份 plan-level Uploads 结构（keywords/crowds/skus 各自 periods），供自动调整中心做
  // 三维度调价建议。SKU 报表无计划名，按「营销场景」分组为伪计划。单月快照归一为 2026-07。
  if (pathname === '/api/scan-detail' && req.method === 'POST') {
    try {
      const baseDir = __dirname;
      const detailDir = path.join(baseDir, '明细');
      const xlsx = require('xlsx');
      if (!fs.existsSync(detailDir)) fs.mkdirSync(detailDir, { recursive: true });
      const entries = fs.readdirSync(detailDir).filter(fn => /\.(xlsx|xls|csv)$/i.test(fn) && !fn.startsWith('~$'));
      if (!entries.length) {
        sendJson(res, { success: false, message: '明细文件夹为空：请把关键词/人群/SKU 报表(csv/xlsx)放入 E:\\京东推广自动化\\明细\\' });
        return;
      }
      const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return isNaN(n) ? 0 : n; };
      const normPeriod = s => { const m = /(\d{4})(\d{2})/.exec(String(s || '')); return m ? (m[1] + '-' + m[2]) : '2026-07'; };
      const plans = {};
      const periodsAll = new Set();
      const getPlan = (name, campaignId) => {
        if (!plans[name]) plans[name] = { name, campaignId: campaignId || '', periods: {}, keywords: {}, crowds: {}, skus: {} };
        return plans[name];
      };
      const recFrom = (spent, roi, addCart, click, impression, order) => {
        const r = { spent: num(spent), roi: num(roi), addCart: num(addCart), click: num(click), impression: num(impression), order: num(order) };
        r.addRate = r.click > 0 ? +(r.addCart / r.click * 100).toFixed(2) : 0;
        return r;
      };
      const aggPlan = (p, period, rec) => {
        const b = p.periods[period] || { spent: 0, addCart: 0, click: 0, impression: 0, order: 0 };
        b.spent += rec.spent; b.addCart += rec.addCart; b.click += rec.click; b.impression += rec.impression; b.order += rec.order;
        p.periods[period] = b;
      };
      let kindKw = 0, kindCr = 0, kindSku = 0;
      for (const fn of entries) {
        const full = path.join(detailDir, fn);
        let rows;
        try {
          const buf = fs.readFileSync(full);
          const wb = xlsx.read(buf, { type: 'buffer' });
          const sheet = wb.Sheets[wb.SheetNames[0]];
          rows = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
        } catch (e) { continue; }
        const header = (rows[0] || []).map(c => String(c).trim());
        const I = name => header.indexOf(name);
        const ki = I('关键词'), pi = I('推广计划'), pli = I('计划ID'), ui = I('单元ID'),
              si = I('花费'), roiI = I('投产比'), ai = I('总加购数'), ci = I('点击数'), ii = I('展现数'), oi = I('总订单行'),
              ti = I('点击时间'), crowdi = I('人群名称'), crowdIdI = I('人群ID'),
              skuNameI = I('跟单SKU名称'), skuIdI = I('跟单SKU ID'), di = I('日期'), sceneI = I('营销场景'), goalI = I('营销目标');
        if (ki >= 0 && pi >= 0) {
          kindKw++;
          for (let i = 1; i < rows.length; i++) {
            const r = rows[i]; const planName = r[pi]; if (!planName) continue;
            const period = normPeriod(r[ti]); periodsAll.add(period);
            const p = getPlan(planName, r[pli]);
            const kwName = r[ki]; if (!kwName) continue;
            const rec = recFrom(r[si], r[roiI], r[ai], r[ci], r[ii], r[oi]);
            const k = p.keywords[kwName] || (p.keywords[kwName] = { name: kwName, keywordId: '', periods: {} });
            k.periods[period] = rec; k.campaignId = r[pli] || ''; k.unitId = r[ui] || '';
            aggPlan(p, period, rec);
          }
        } else if (crowdi >= 0 && pi >= 0) {
          kindCr++;
          for (let i = 1; i < rows.length; i++) {
            const r = rows[i]; const planName = r[pi]; if (!planName) continue;
            const period = normPeriod(r[ti]); periodsAll.add(period);
            const p = getPlan(planName, r[pli]);
            const cName = r[crowdi]; if (!cName) continue;
            const rec = recFrom(r[si], r[roiI], r[ai], r[ci], r[ii], r[oi]);
            const c = p.crowds[cName] || (p.crowds[cName] = { name: cName, crowdId: '', periods: {} });
            c.periods[period] = rec; c.crowdId = r[crowdIdI] || ''; c.campaignId = r[pli] || '';
            aggPlan(p, period, rec);
          }
        } else if (skuNameI >= 0) {
          kindSku++;
          for (let i = 1; i < rows.length; i++) {
            const r = rows[i];
            const scene = r[sceneI] || r[goalI] || '商品';
            const period = normPeriod(r[di]); periodsAll.add(period);
          const planName = 'SKU·' + scene;
          const p = getPlan(planName, '');
          p.scene = scene;   // 保存营销场景，供前端分渠道诊断按营销场景映射渠道（不再用计划名推断）
          const skuName = r[skuNameI]; if (!skuName) continue;
            const rec = recFrom(r[si], r[roiI], r[ai], r[ci], r[ii], r[oi]);
            const s = p.skus[skuName] || (p.skus[skuName] = { name: skuName, skuId: '', periods: {} });
            s.periods[period] = rec; s.skuId = r[skuIdI] || '';
            aggPlan(p, period, rec);
          }
        }
      }
      // 计划级 period 补全 roi/addRate（聚合计，非求和）
      Object.values(plans).forEach(p => {
        Object.keys(p.periods).forEach(period => {
          const b = p.periods[period];
          b.roi = b.spent > 0 ? +(b.order / b.spent).toFixed(2) : 0;
          b.addRate = b.click > 0 ? +(b.addCart / b.click * 100).toFixed(2) : 0;
        });
      });
      // SKU 维度仅保留花费 top 的若干：原始报表可达数万行，既超 localStorage 配额又使表格无法使用
      const SKU_CAP_PER_SCENE = 500;
      const spendOfSku = s => Object.values(s.periods).reduce((t, pr) => t + (pr.spent || 0), 0);
      Object.values(plans).forEach(p => {
        const skuKeys = Object.keys(p.skus);
        if (skuKeys.length > SKU_CAP_PER_SCENE) {
          const keep = skuKeys.sort((a, b) => spendOfSku(p.skus[b]) - spendOfSku(p.skus[a])).slice(0, SKU_CAP_PER_SCENE);
          const kept = {};
          keep.forEach(k => { kept[k] = p.skus[k]; });
          p.skus = kept;
        }
      });
      const periods = [...periodsAll].sort((a, b) => {
        const pk = s => { const m = /(\d{4})-(\d{2})/.exec(s); return m ? (+m[1]) * 12 + (+m[2]) : 0; };
        return pk(a) - pk(b);
      });
      const obj = {
        meta: { uploadedAt: new Date().toLocaleString('zh-CN'), periodType: 'month', fieldMap: {}, periods, fileName: '明细报表: ' + entries.join(' + '), detailScan: true, files: entries, kinds: { kw: kindKw, crowd: kindCr, sku: kindSku } },
        plans
      };
      appendAudit('upload', { detailScan: true, files: entries, planCount: Object.keys(plans).length });
      sendJson(res, { success: true, obj, planCount: Object.keys(plans).length, kinds: { kw: kindKw, crowd: kindCr, sku: kindSku } });
    } catch (e) {
      sendJson(res, { success: false, message: '明细扫描失败: ' + e.message });
    }
    return;
  }

  // ========== 大模型诊断代理（全AI流程·LLM）==========
  if (pathname === '/api/llm' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '无效请求' })); return; }
    const config = loadConfig();
    const llm = config.llm || {};
    if (!llm.baseURL || !llm.apiKey) {
      sendJson(res, { success: false, message: '未配置大模型：请在 api_config.json 的 llm 字段填写 baseURL / apiKey / model' });
      return;
    }
    const model = llm.model || 'deepseek-v4-flash';
    const messages = Array.isArray(body.messages) ? body.messages
      : [{ role: 'system', content: body.system || '' }, { role: 'user', content: body.prompt || '' }].filter(m => m.content);
    // —— 重试 + 退避 + usage 遥测（自进化 P0-1）——
    // 可重试：限流 429 / 服务端 5xx（含网络抖动 / httpsRequest 超时）。
    // 业务层 4xx（401 鉴权失败等）不重试，直接失败，避免无谓打 DeepSeek。
    const sleep = ms => new Promise(res => setTimeout(res, ms));
    const MAX_RETRIES = 2;
    const base = llm.baseURL.replace(/\/+$/, '');
    const u = new URL(base + '/chat/completions');
    const payload = JSON.stringify({
      model,
      messages,
      temperature: (body.temperature != null) ? body.temperature : 0.3,
      ...(body.json ? { response_format: { type: 'json_object' } } : {})
    });
    const authHeader = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + llm.apiKey };
    let lastErr = null, lastStatus = null;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        // timeout 对齐前端 callLLM 的 45s（取 40000，留余量），覆盖默认 30000
        const r = await httpsRequest(u.href, { method: 'POST', timeout: 40000, headers: authHeader }, payload);
        lastStatus = r.status;
        // 可重试：限流 / 服务端错误
        if (r.status === 429 || r.status >= 500) {
          lastErr = new Error('HTTP ' + r.status);
          if (attempt < MAX_RETRIES) {
            let waitMs = 600 * Math.pow(2, attempt); // 600 / 1200ms 指数退避
            const ra = r.headers && (r.headers['retry-after'] || r.headers['Retry-After']);
            if (ra) { const sec = parseInt(ra, 10); if (!isNaN(sec)) waitMs = Math.max(waitMs, sec * 1000); }
            appendAudit('llm', { model, json: !!body.json, success: false, retry: true, attempt, status: r.status, message: '可重试，退避' + waitMs + 'ms' });
            await sleep(waitMs);
            continue;
          }
          break;
        }
        // 2xx：解析结果
        let json = null;
        try { json = JSON.parse(r.body); } catch (e) { /* ignore */ }
        const content = (json && json.choices && json.choices[0] && json.choices[0].message)
          ? json.choices[0].message.content : r.body;
        const usage = (json && json.usage) || null; // 成本遥测：token 用量
        appendAudit('llm', { model, json: !!body.json, success: true, attempt, usage, contentLen: (content || '').length });
        sendJson(res, { success: true, content, raw: json, usage });
        return;
      } catch (e) {
        lastErr = e;
        if (attempt < MAX_RETRIES) {
          const waitMs = 600 * Math.pow(2, attempt);
          appendAudit('llm', { model, json: !!body.json, success: false, retry: true, attempt, error: e.message, message: '网络/超时，退避' + waitMs + 'ms' });
          await sleep(waitMs);
          continue;
        }
        break;
      }
    }
    appendAudit('llm', { model: (llm.model || 'deepseek-v4-flash'), json: !!body.json, success: false, status: lastStatus, error: (lastErr && lastErr.message) || ('HTTP ' + lastStatus), message: '已重试' + MAX_RETRIES + '次仍失败' });
    sendJson(res, { success: false, message: 'LLM调用失败(已重试' + MAX_RETRIES + '次): ' + ((lastErr && lastErr.message) || ('HTTP ' + lastStatus)) });
    return;
  }

  // ========== 京小通官方智能投放助手代理（转发到 atoms-api.jd.com）==========
  // 唯一真源：api_config.json → jxt.token（由 node _jxt_auth.js 维护）。
  // 下方读 skill .credentials.json 只是历史兼容兜底（jd-ads-assistant 未装到用户级时该路径不存在，
  // 属正常情况，不再作为推荐路径）。
  if (pathname === '/api/jxt' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '无效请求' })); return; }
    const query = (body && typeof body.query === 'string' && body.query.trim()) ? body.query.trim() : '';
    if (!query) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '缺少 query' })); return; }
    const config = resolveConfig();
    let pin = (config.jxt && config.jxt.pin) || '';
    let token = (config.jxt && config.jxt.token) || '';
    if (!token) {
      // 回退：读京小通 skill 凭据文件（用户级安装路径）
      try {
        const credPath = path.join(os.homedir(), '.workbuddy', 'skills', 'jd-ads-assistant', 'scripts', '.credentials.json');
        if (fs.existsSync(credPath)) {
          const cred = JSON.parse(fs.readFileSync(credPath, 'utf8'));
          const cur = cred && cred.currentPin && cred.accounts && cred.accounts[cred.currentPin] ? cred.accounts[cred.currentPin] : null;
          if (cur && cur.token) { token = cur.token; pin = pin || cred.currentPin; }
        }
      } catch (e) { /* ignore */ }
    }
    if (!token) {
      sendJson(res, { success: false, message: '未找到京小通授权 token。修复：node _jxt_auth.js <session_token>（写入唯一真源 api_config.json:jxt.token）；拿 token 见 node _jxt_health.js 打印的授权链接。' });
      return;
    }
    try {
      const payload = JSON.stringify({ query, reqType: '43' });
      const r = await httpsRequest('https://atoms-api.jd.com/ap-sj/conversation/event-stream/sync', {
        method: 'POST',
        timeout: 90000,
        headers: {
          'Content-Type': 'application/json',
          'x-session-token': token,
          'loginMode': '10',
          'siteId': '0'
        }
      }, payload);
      let json = null;
      try { json = JSON.parse(r.body); } catch (e) { /* ignore */ }
      const data = (json && json.data && json.data.answer) ? json.data.answer : null;
      const expired = !!(json && json.code === -6002);
      appendAudit('jxt', { query: query.slice(0, 120), pin, success: !!(json && json.code === 1), code: json ? json.code : null, msg: json ? json.msg : null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        code: json ? json.code : null,
        msg: json ? json.msg : '',
        data,
        pin,
        hint: expired
          ? 'token 已被服务端回收（code=-6002）：执行 node _jxt_reauth_browser.js 静默续期，或 node _jxt_auth.js <session_token> 重授权。注意：重授权后 token 值可能与旧值相同，属正常。'
          : undefined
      }));
    } catch (e) {
      sendJson(res, { success: false, message: '京小通调用失败: ' + e.message });
    }
    return;
  }

  // ========== 审计日志读取 ==========
  if (pathname === '/api/audit') {
    const limit = parseInt(parsedUrl.query.limit, 10) || 100;
    const arr = readAuditEntries(limit);
    sendJson(res, { success: true, total: arr.length, entries: arr.slice(-limit).reverse() });
    return;
  }

  // ========== 写回专用通道（2026-11-27）==========
  // 关键词改价、计划预算不再走通用 /api/call，统一到这里，强制四件事：
  //   ① 方法白名单（kind=keyword/budget 各只放行对应方法，防止借写通道调任意接口）
  //   ② 数值区间兜底（出价 0.01~100 元、预算 1~500 万，深层扫描数组与嵌套对象）
  //   ③ dryRun（默认预演，只有显式 dryRun:false 才真写；预演会返回将要写入的内容）
  //   ④ 幂等（同一轮次 + 同一对象 + 同一目标值只写一次，防止重试造成重复改价）
  if (pathname === '/api/write/guarded' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch (e) {}
    const kind = String(body.kind || '');
    const method = String(body.method || '');
    const params = body.params || {};
    const roundId = String(body.roundId || '');
    const source = String(body.source || 'manual');
    const dryRun = body.dryRun !== false;          // 默认预演
    const idemKey = String(body.idemKey || '');
    const deny = (msg) => {
      appendAudit('write-rejected', { kind, method, params, roundId, source, dryRun, reason: msg });
      sendJson(res, { success: false, rejected: true, message: msg });
    };
    // ① 白名单
    if (kind !== 'keyword' && kind !== 'budget') return deny('kind 必须是 keyword 或 budget');
    if (kind === 'keyword' && !(/keyword/i.test(method) && /(update|add|delete)/i.test(method))) return deny('非关键词写方法，拒绝：' + method);
    if (kind === 'budget' && !(/budget/i.test(method))) return deny('非预算写方法，拒绝：' + method);
    // ② 区间兜底（深层扫描）
    const bad = [];
    const scan = (node, path) => {
      if (node == null) return;
      if (Array.isArray(node)) { node.forEach((x, i) => scan(x, path + '[' + i + ']')); return; }
      if (typeof node !== 'object') return;
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (v && typeof v === 'object') { scan(v, path + '.' + k); continue; }
        if (kind === 'keyword' && /^(keywordPrice|price|pcBid|wlBid|keywordMobilePrice)$/.test(k)) {
          const n = Number(v);
          if (!isFinite(n) || n < 0.01 || n > 100) bad.push(path + '.' + k + '=' + v);
        }
        if (kind === 'budget' && /^(dayBudget|budget)$/.test(k)) {
          const n = Number(v);
          if (!isFinite(n) || n < 1 || n > 5000000) bad.push(path + '.' + k + '=' + v);
        }
      }
    };
    scan(params, 'params');
    if (bad.length) return deny('数值越界：' + bad.slice(0, 6).join('; '));
    // ④ 幂等
    const idemFile = path.join(__dirname, 'data', 'write_idem.json');
    let idem = {};
    try { idem = JSON.parse(fs.readFileSync(idemFile, 'utf8')); } catch (e) { idem = {}; }
    const now = Date.now();
    for (const k of Object.keys(idem)) { if (now - Number(idem[k] || 0) > 24 * 3600 * 1000) delete idem[k]; }
    if (idemKey && idem[idemKey] && now - Number(idem[idemKey]) < 30 * 60 * 1000) {
      appendAudit('write-idempotent', { kind, method, roundId, source, idemKey });
      sendJson(res, { success: true, idempotent: true, message: '同一轮次已写过相同内容，跳过重复写回', data: null });
      return;
    }
    // ③ 预演
    if (dryRun) {
      appendAudit('write-dryrun', { kind, method, params, roundId, source });
      sendJson(res, { success: true, dryRun: true, wouldWrite: { kind, method, params }, message: '预演：未调用京东接口' });
      return;
    }
    // 真实写回
    try {
      const cfg = resolveConfig();
      const result = await callJztAPI(method, params, cfg);
      const errResp = result && result.error_response ? result.error_response : null;
      if (idemKey) { idem[idemKey] = now; try { fs.writeFileSync(idemFile, JSON.stringify(idem), 'utf8'); } catch (e) {} }
      appendAudit('write', {
        kind, method, params, roundId, source, success: !errResp,
        jdError: errResp ? (errResp.zh_desc || errResp.msg || JSON.stringify(errResp)) : null
      });
      sendJson(res, { success: true, data: result });
    } catch (e) {
      appendAudit('write', { kind, method, params, roundId, source, success: false, jdError: e.message });
      sendJson(res, { success: false, message: '写回异常: ' + e.message });
    }
    return;
  }

  // ========== 自动调整总开关（2026-11-27）==========
  // 之所以放在服务端：浏览器 localStorage 是按 profile 隔离的，无人值守用的是独立 profile，
  // 读不到你日常浏览器里的开关。放这里，「是否允许无人值守写回」只有一个唯一事实来源。
  if (pathname === '/api/automation/config') {
    const f = path.join(__dirname, 'data', 'automation_config.json');
    if (req.method === 'POST') {
      try {
        const b = JSON.parse(await readBody(req) || '{}');
        const cur = (() => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return {}; } })();
        const next = Object.assign({ autoExecute: false }, cur, b, { updatedAt: new Date().toISOString() });
        ensureDataDir();
        fs.writeFileSync(f, JSON.stringify(next, null, 2), 'utf8');
        appendAudit('automation-config', { from: cur.autoExecute, to: next.autoExecute });
        sendJson(res, { success: true, config: next });
      } catch (e) {
        sendJson(res, { success: false, message: e.message });
      }
      return;
    }
    let cfg = { autoExecute: false };
    try { cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(f, 'utf8'))); } catch (e) { /* 默认关闭 */ }
    sendJson(res, Object.assign({ success: true }, cfg));
    return;
  }

  // ========== 自动调整运行台账（2026-11-27）==========
  // 用途：无人值守入口（页面 ?autorun=1）每轮把「建议数/是否写回/轮次号/风控状态」写进
  // data/automation_runs.jsonl；运行器脚本与看板都读它，作为「这一轮到底跑没跑」的唯一依据。
  if (pathname === '/api/automation/log' && req.method === 'POST') {
    try {
      const b = JSON.parse(await readBody(req) || '{}');
      ensureDataDir();
      const f = path.join(__dirname, 'data', 'automation_runs.jsonl');
      const line = JSON.stringify(Object.assign({ at: new Date().toISOString(), pid: process.pid }, b)) + '\n';
      fs.appendFileSync(f, line, 'utf8');
      const sp = path.join(__dirname, 'data', 'automation_status.json');
      fs.writeFileSync(sp, JSON.stringify(Object.assign({ at: new Date().toISOString() }, b), null, 2), 'utf8');
      sendJson(res, { success: true });
    } catch (e) {
      sendJson(res, { success: false, message: e.message });
    }
    return;
  }
  if (pathname === '/api/automation/last') {
    let last = null, total = 0;
    try {
      const f = path.join(__dirname, 'data', 'automation_runs.jsonl');
      if (fs.existsSync(f)) {
        const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
        total = lines.length;
        last = JSON.parse(lines[lines.length - 1]);
      }
    } catch (e) { /* ignore */ }
    sendJson(res, { success: true, total, last });
    return;
  }

  // ========== 服务端调度锁（唯一 runId + 幂等，防止多实例/多时段重复写回）==========
  const lockFile = path.join(__dirname, 'data', 'automation_locks.json');
  const readLocks = () => { try { return JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch (e) { return {}; } };
  const writeLocks = o => { ensureDataDir(); fs.writeFileSync(lockFile, JSON.stringify(o, null, 2), 'utf8'); };
  if (pathname === '/api/automation/claim' && req.method === 'POST') {
    try {
      const b = JSON.parse(await readBody(req) || '{}');
      const runId = String(b.runId || ''), slot = String(b.slot || 'manual');
      if (!runId) { sendJson(res, { success:false, message:'缺少 runId' }); return; }
      const locks = readLocks(), now = Date.now(), cur = locks[slot];
      if (cur && cur.runId !== runId && cur.status === 'running' && now - cur.at < 15 * 60 * 1000) {
        sendJson(res, { success:true, acquired:false, reason:'该时段已有运行中的任务', holder:cur.runId });
      } else {
        locks[slot] = { runId, status:'running', at:now, pid:process.pid };
        writeLocks(locks);
        sendJson(res, { success:true, acquired:true, slot, runId });
      }
    } catch (e) { sendJson(res, { success:false, message:e.message }); }
    return;
  }
  if (pathname === '/api/automation/release' && req.method === 'POST') {
    try {
      const b = JSON.parse(await readBody(req) || '{}');
      const runId = String(b.runId || ''), slot = String(b.slot || 'manual');
      const locks = readLocks();
      if (locks[slot] && locks[slot].runId === runId) {
        locks[slot] = Object.assign(locks[slot], { status:b.status || 'done', at:Date.now(), message:String(b.message || '').slice(0, 300) });
        writeLocks(locks);
      }
      sendJson(res, { success:true });
    } catch (e) { sendJson(res, { success:false, message:e.message }); }
    return;
  }
  if (pathname === '/api/automation/locks') {
    sendJson(res, { success:true, locks:readLocks() });
    return;
  }

  // ========== 日报 -70% 阈值告警推送（P1-7）==========
  // 数据源：_daily_calc.js 产出的 _write_ready_<date>.json（review 非空 = 有异常渠道）。
  // 行为：有异常 → 按通道优先级推送；无异常 → 静默（不打扰）。force=true 时无异常也推送（联调用）。
  // 通道优先级（用户企微现状：只配了智能表格 webhook，4 列schema 承载不了告警文本）：
  //   1) wecom_config.json: alertWebhook（企微群机器人 webhook，markdown 全文）← 推荐，群里加机器人 30 秒配好
  //   2) smartsheetWebhook（智能表格，写一行「异常告警」标记，文本进本地 _alert_<date>.md）
  //   3) 自建应用文本（corpId/secret/agentId/toUser 配全时）
  // 无论走哪条通道，告警全文都落 _alert_<date>.md + push 日志，可回查。
  if (pathname === '/api/daily-alert' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req)); } catch (e) { body = {}; }
    let date = (body && body.date) ? String(body.date) : null;
    let file = null;
    if (date) {
      const p = path.join(__dirname, '_write_ready_' + date + '.json');
      if (fs.existsSync(p)) file = p;
    } else {
      const cands = fs.readdirSync(__dirname)
        .filter(f => /^_write_ready_\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .map(f => ({ f, d: f.slice('_write_ready_'.length, -5) }))
        .sort((a, b) => (a.d < b.d ? -1 : 1));
      if (cands.length) { file = path.join(__dirname, cands[cands.length - 1].f); date = cands[cands.length - 1].d; }
    }
    if (!file) {
      sendJson(res, { success: true, sent: false, message: '未找到 _write_ready_*.json（先跑 wps_live_run.js 生成直写清单）' });
      return;
    }
    let wr = null;
    try { wr = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { wr = null; }
    if (!wr) {
      sendJson(res, { success: false, sent: false, message: '_write_ready 文件解析失败: ' + file });
      return;
    }
    const review = Array.isArray(wr.review) ? wr.review : [];
    const force = !!(body && body.force);
    if (!review.length && !force) {
      appendPushLog({ at: new Date().toISOString(), date, trigger: 'daily-alert', channel: 'none', ok: true, sent: false, errcode: null, errmsg: '无异常渠道，静默' });
      sendJson(res, { success: true, sent: false, date, reviewCount: 0, message: '无异常渠道，静默不推送' });
      return;
    }
    let txt = '**【TW-POP 日报异常告警】' + date + '**\n';
    txt += '需人工确认渠道 ' + review.length + ' 个（已从 AirScript 直写清单剔除，WPS 保留原值）：\n';
    review.forEach(r => { txt += '> · ' + r.name + '：' + r.reasons.join('；') + '\n'; });
    if (wr.dualCaliber) {
      const dc = wr.dualCaliber;
      txt += '\n⚠️ 基线上修双口径：基线成交额 ' + dc.baseReportSum.toFixed(2) + ' → 实拉 ' + dc.baseRepullSum.toFixed(2) +
        '（' + (dc.revisionPct >= 0 ? '+' : '') + dc.revisionPct + '%），环比主口径 = vs 昨日报告值。\n';
    }
    txt += '\n处理：核对京准通后台 → 确认无异常后把该渠道加回 CONFIG.approvedChannels 重跑 AirScript 即可补写。';
    // 本地保底落盘（任何通道都写）
    const alertFile = path.join(__dirname, '_alert_' + date + '.md');
    fs.writeFileSync(alertFile, '# TW-POP 日报异常告警 ' + date + '\n\n' +
      txt.replace(/\*\*/g, '').replace(/^> /gm, '') + '\n\n---\n生成时间：' + new Date().toLocaleString('zh-CN') + '\n', 'utf8');
    // 通道选择
    const wc0 = loadWecomCfg();
    const robotUrl = (wc0.alertWebhook || '').trim();
    let sr, channel;
    if (robotUrl) {
      channel = 'webhook-robot';
      try {
        const rb = JSON.stringify({ msgtype: 'markdown', markdown: { content: txt.slice(0, 3800) } });
        const resp = await httpsRequest(robotUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, rb);
        const d = JSON.parse(resp.body);
        sr = (d.errcode === 0) ? { ok: true, sent: true, errcode: 0, errmsg: 'ok' } : { ok: false, sent: false, errcode: d.errcode, errmsg: d.errmsg || ('errcode=' + d.errcode) };
      } catch (e) { sr = { ok: false, sent: false, message: '群机器人 webhook 异常: ' + e.message }; }
    } else if ((wc0.channel !== 'text') && !!(wc0.smartsheetWebhook || '').trim()) {
      // 智能表格：写「异常告警」标记行（文本容量受限，全文看 _alert_<date>.md）
      channel = 'smartsheet';
      const fm = wc0.smartsheetFieldMap || {};
      const ftypes = wc0.smartsheetFieldTypes || {};
      const pack = (fid, val) => (ftypes[fid] === 'single_select' ? [{ text: String(val) }] : val);
      const vals = {};
      const pf = (cname, val) => { const fid = ssColId(fm, cname); if (fid && val != null && val !== '') vals[fid] = pack(fid, val); };
      pf('date', date); pf('account', (wc0.store || '').trim() || 'POP'); pf('type', '异常告警');
      if (Object.keys(vals).length) sr = await wecomPushSmartsheet([{ values: vals }]);
      else sr = { ok: false, sent: false, message: '智能表格字段映射为空（date/account/type 均未映射），告警仅落本地 _alert_' + date + '.md' };
    } else {
      channel = 'text';
      sr = await wecomSendText(txt);
    }
    appendPushLog({ at: new Date().toISOString(), date, trigger: 'daily-alert', channel, ok: sr.ok, sent: sr.sent === true, errcode: sr.errcode != null ? sr.errcode : null, errmsg: (sr.errmsg || sr.message || '') + (sr.sent ? '' : '；全文见 _alert_' + date + '.md') });
    sendJson(res, { success: true, sent: sr.sent === true, date, reviewCount: review.length, channel, message: sr.message || (sr.sent ? 'ok' : 'send-failed'), alertFile });
    return;
  }

  // ========== 护栏统计（自进化 P2）：聚合审计日志，输出成本/可靠性指标 ==========
  if (pathname === '/api/guardrail-stats') {
    let arr = [];
    try { arr = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8')); } catch (e) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    const llm = { calls:0, ok:0, fail:0, retries:0, promptTokens:0, completionTokens:0, totalTokens:0, lastAt:null };
    const write = { calls:0, ok:0, fail:0, byMethod:{} };
    arr.forEach(e => {
      if (e.type === 'llm') {
        llm.calls++;
        if (e.success) llm.ok++; else llm.fail++;
        if (e.retry) llm.retries++;
        if (e.usage) {
          llm.promptTokens += (e.usage.prompt_tokens || 0);
          llm.completionTokens += (e.usage.completion_tokens || 0);
          llm.totalTokens += (e.usage.total_tokens || 0);
        }
        if (e.ts) llm.lastAt = e.ts;
      } else if (e.type === 'write') {
        write.calls++;
        if (e.success) write.ok++; else write.fail++;
        const m = e.method || 'unknown';
        write.byMethod[m] = write.byMethod[m] || { ok:0, fail:0 };
        if (e.success) write.byMethod[m].ok++; else write.byMethod[m].fail++;
      }
    });
    // 成本估算（参考 DeepSeek 公开价：输入 ¥1/1M tokens、输出 ¥2/1M tokens），仅估算
    const estCostCNY = +((llm.promptTokens * 1 + llm.completionTokens * 2) / 1e6).toFixed(4);
    const llmRate = llm.calls ? +(llm.ok / llm.calls * 100).toFixed(1) : null;
    const writeRate = write.calls ? +(write.ok / write.calls * 100).toFixed(1) : null;
    sendJson(res, { success: true, llm: Object.assign({}, llm, { successRate: llmRate, estCostCNY }), write: Object.assign({}, write, { successRate: writeRate }) });
    return;
  }

  // ========== 近30天上柜新品名单（按当前账号隔离：data/new_products.<accountId>.json，缺失回退全局旧文件） ==========
  if (pathname === '/api/new-products' && req.method === 'POST') {
    try {
      const _scopeCfg = loadConfig();
      const _scopeId = currentAccountId(_scopeCfg);
      const suf = _scopeId ? '.' + _scopeId : '';
      const f = path.join(__dirname, 'data', 'new_products' + suf + '.json');
      const fallbackF = path.join(__dirname, 'data', 'new_products.json');
      const useFallback = !fs.existsSync(f) && fs.existsSync(fallbackF);
      const src = useFallback ? fallbackF : f;
      const raw = fs.existsSync(src) ? fs.readFileSync(src, 'utf8') : '{"skus":[],"count":0}';
      let obj = { skus: [], count: 0 };
      try { obj = JSON.parse(raw); } catch (e) { obj = { skus: [], count: 0 }; }
      obj.accountId = _scopeId || '';
      obj.accountName = currentAccountName(_scopeCfg);
      if (useFallback) obj.fallback = true; // 该账号尚无专属名单，展示的是全局旧名单（提示前端避免误判）
      sendJson(res, obj);
    } catch (e) {
      sendJson(res, { success: false, message: e.message, skus: [], count: 0 });
    }
    return;
  }

  // ========== 企业微信自建应用：配置/状态/发送 + 新品SKU日消耗（2026-09-04 新增） ==========
  if (pathname === '/api/wecom/status') {
    const wc = loadWecomCfg();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      enabled: !!wc.enabled,
      channel: wc.channel || 'text',
      corpId: maskMid(wc.corpId), agentId: maskMid(wc.agentId), toUser: wc.toUser || '',
      dailyPushTime: wc.dailyPushTime || '10:10',
      smartsheetWebhookConfigured: !!(wc.smartsheetWebhook || '').trim(),
      smartsheetFieldCount: Object.keys(wc.smartsheetFieldMap || {}).length,
      configured: !!(wc.corpId && wc.secret && wc.agentId && wc.toUser) || (!!(wc.smartsheetWebhook || '').trim()),
      cfgFile: WECOM_CFG_FILE
    }));
    return;
  }
  if (pathname === '/api/wecom/save-config' && req.method === 'POST') {
    try {
      const body = JSON.parse(await readBody(req));
      const wc = loadWecomCfg();
      if (typeof body.enabled === 'boolean') wc.enabled = body.enabled;
      if (body.corpId && !String(body.corpId).includes('****')) wc.corpId = String(body.corpId).trim();
      if (body.agentId && !String(body.agentId).includes('****')) wc.agentId = String(body.agentId).trim();
      if (body.secret && !String(body.secret).includes('****')) wc.secret = String(body.secret).trim();
      if (body.toUser !== undefined) wc.toUser = String(body.toUser).trim();
      if (body.dailyPushTime !== undefined) wc.dailyPushTime = String(body.dailyPushTime).trim();
      if (body.channel === 'text' || body.channel === 'smartsheet') wc.channel = body.channel;
      if (body.smartsheetWebhook !== undefined) wc.smartsheetWebhook = String(body.smartsheetWebhook).trim();
      if (body.smartsheetFieldMap !== undefined && typeof body.smartsheetFieldMap === 'object') wc.smartsheetFieldMap = body.smartsheetFieldMap;
      if (body.accountId !== undefined) wc.accountId = String(body.accountId).trim();
      saveWecomCfg(wc); wecomTokenCache = null;
      sendJson(res, { success: true, enabled: !!wc.enabled, configured: !!(wc.corpId && wc.secret && wc.agentId && wc.toUser) });
    } catch (e) {
      sendJson(res, { success: false, message: e.message });
    }
    return;
  }
  if (pathname === '/api/sku-newproduct/digest') {
    let body = {};
    if (req.method === 'POST') { try { body = JSON.parse(await readBody(req)); } catch (e) { body = {}; } }
    else { body = parsedUrl.query || {}; }
    const mode = body.mode || 'preview';      // preview=仅统计预览；push=统计并推送到企业微信
    try {
      const d = await skuDailyDigest({ date: body.date, accountId: body.accountId, debug: true });
      if (!d.ok) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); return; }
      const out = Object.assign({}, d, { sent: false });
      if (mode === 'push') {
        const wcp = loadWecomCfg();
        const useSs = (wcp.channel !== 'text') && !!(wcp.smartsheetWebhook || '').trim();
        const sr = useSs ? await wecomPushSmartsheet(digestToSsRows(d)) : await wecomSendText(d.text);
        out.sent = sr.sent === true; out.errcode = sr.errcode != null ? sr.errcode : null;
        out.errmsg = sr.errmsg || sr.message || '';
        appendPushLog({ at: new Date().toISOString(), date: d.date, accountId: d.accountId, accountName: d.accountName, channel: useSs ? 'smartsheet' : 'text', rows: sr.rows || 0, ok: sr.ok, sent: sr.sent === true, errcode: sr.errcode != null ? sr.errcode : null, errmsg: (sr.errmsg || sr.message || '') });
        if (!sr.ok) out.message = sr.message;
      }
      sendJson(res, out);
    } catch (e) {
      sendJson(res, { ok: false, message: '统计异常: ' + e.message });
    }
    return;
  }

  // ========== 关键词/人群/SKU 日报分析 ==========
  if (pathname === '/api/daily-analysis' && req.method === 'POST') {
    try {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : {};
      const out = generateDailyAnalysis(body.date || yesterdayBeijing(), body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, date: out.date, url: out.url, mdPath: out.mdPath, counts: out.counts, stats: out.stats, md: out.md }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: e.message }));
    }
    return;
  }
  if (pathname === '/api/daily-analysis/snapshot' && req.method === 'POST') {
    try {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : {};
      const out = saveDailySnapshot(body.date || yesterdayBeijing(), body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, date: out.date, counts: out.counts }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: e.message }));
    }
    return;
  }
  if (pathname === '/api/daily-analysis/list' && req.method === 'GET') {
    try {
      const list = fs.existsSync(DAILY_ANALYSIS_DIR) ? fs.readdirSync(DAILY_ANALYSIS_DIR, { withFileTypes: true })
        .filter(d => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
        .map(d => ({ date: d.name, url: '/data/daily_analysis/' + d.name + '/daily_report.md' }))
        .sort((a, b) => b.date.localeCompare(a.date)) : [];
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, list }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: e.message }));
    }
    return;
  }

  // ========== 静态文件服务 ==========
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.join(__dirname, filePath);

  // 安全检查：防止目录遍历
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const ext = path.extname(filePath);
  const contentType = MIME[ext] || 'application/octet-stream';

  // 2026-12-15：改为内存缓存 + gzip + ETag/304（见 serveStaticFile），404/500 在函数内处理
  serveStaticFile(req, res, filePath, contentType);
});


// ===== 定时任务补跑状态（2026-12-15）=====
// 原逻辑用「当前 HH:mm === 目标时间」判断，进程在该分钟重启/阻塞就整天漏跑；
// 改为「当前 ≥ 目标时间且未超补跑窗口且当天未跑过」：错过可在窗口内补跑，落盘防重启后重复推送。
const TIMER_STATE_FILE = path.join(__dirname, 'data', 'timer_state.json');
const CATCHUP_WINDOW_MIN = 120;      // 目标时间后 2 小时内可补跑，超窗跳过等次日（避免深夜重启突然推送）
let _timerState = null;
function loadTimerState() {
  if (_timerState) return _timerState;
  try { _timerState = JSON.parse(fs.readFileSync(TIMER_STATE_FILE, 'utf8')) || {}; } catch (e) { _timerState = {}; }
  return _timerState;
}
function saveTimerState() {
  try { ensureDataDir(); fs.writeFileSync(TIMER_STATE_FILE, JSON.stringify(_timerState || {}, null, 2), 'utf8'); } catch (e) {}
}
function shouldRunDailyOnce(key, hhmm) {
  const now = beijingNow();
  const curMin = now.getHours() * 60 + now.getMinutes();
  const parts = String(hhmm || '00:00').split(':');
  const tgt = (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
  if (curMin < tgt || curMin > tgt + CATCHUP_WINDOW_MIN) return false;
  const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  const st = loadTimerState();
  if (st[key] === today) return false;
  st[key] = today;
  saveTimerState();
  return true;
}

// ===== 新品SKU日消耗 → 企微 每日自动推送（默认 10:10，仅 enabled 且已配置时触发） =====
setInterval(() => {
  try {
    const wc = loadWecomCfg();
    if (!wc.enabled) return;
    const useSsT = (wc.channel !== 'text') && !!(wc.smartsheetWebhook || '').trim();
    if (!useSsT && (!wc.corpId || !wc.secret || !wc.agentId || !wc.toUser)) return;
    if (!shouldRunDailyOnce('newsku_daily', wc.dailyPushTime || '10:10')) return;
    const day = yesterdayBeijing();
    newskuDailyPushedDate = day;
    (async () => {
      const d = await skuDailyDigest({ date: day, debug: true });
      if (!d.ok || !d.text) { console.warn('[newsku-每日] 统计失败', d.message || ''); return; }
      const useSs = (wc.channel !== 'text') && !!(wc.smartsheetWebhook || '').trim();
      const sr = useSs ? await wecomPushSmartsheet(digestToSsRows(d)) : await wecomSendText(d.text);
      appendPushLog({ at: new Date().toISOString(), date: day, accountId: d.accountId, accountName: d.accountName, trigger: 'timer', channel: useSs ? 'smartsheet' : 'text', rows: sr.rows || 0, ok: sr.ok, sent: sr.sent === true, errcode: sr.errcode != null ? sr.errcode : null, errmsg: (sr.errmsg || sr.message || '') });
      console.log('[newsku-每日] ' + day + ' 推送=' + (sr.sent ? 'OK' : 'FAIL:' + (sr.errmsg || sr.message || '')) + (useSs ? '(智能表格 ' + (sr.rows || 0) + ' 行)' : '') + ' 新品消耗=' + (d.activeSkuCount != null ? d.activeSkuCount : '?') + ' 花费=' + (d.totals ? d.totals.spent : '?'));
    })();
  } catch (e) { console.error('[newsku-每日]', e.message); }
}, 60000);

// ===== 关键词/人群/SKU 日报：每日定时生成（默认 09:00，读取前一日快照） =====
setInterval(() => {
  try {
    if (!shouldRunDailyOnce('daily_analysis', DAILY_ANALYSIS_TIME)) return;
    const day = yesterdayBeijing();
    _dailyAnalysisLastRun = day;
    let snapDay = day;
    let snapFile = path.join(DAILY_ANALYSIS_DIR, day, 'snapshot.json');
    if (!fs.existsSync(snapFile)) {
      // 回退：取不晚于昨天的最近一期快照（服务端无法自行拉取京准通数据，依赖看板同步快照）
      try {
        const dirs = fs.existsSync(DAILY_ANALYSIS_DIR) ? fs.readdirSync(DAILY_ANALYSIS_DIR, { withFileTypes: true })
          .filter(d => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name) && d.name <= day)
          .map(d => d.name).sort() : [];
        for (let i = dirs.length - 1; i >= 0; i--) {
          const f = path.join(DAILY_ANALYSIS_DIR, dirs[i], 'snapshot.json');
          if (fs.existsSync(f)) { snapDay = dirs[i]; snapFile = f; break; }
        }
      } catch (e) {}
    }
    if (!fs.existsSync(snapFile)) {
      console.warn('[日报分析] ' + day + ' 无快照，跳过自动生成（可打开看板点击「生成日报分析」）');
      return;
    }
    const data = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
    const out = generateDailyAnalysis(snapDay, data);
    console.log('[日报分析] 已生成 ' + out.mdPath + '（关键词 ' + out.counts.keyword + ' / 人群 ' + out.counts.crowd + ' / SKU ' + out.counts.sku + '）');
  } catch (e) { console.error('[日报分析] 自动生成失败:', e.message); }
}, 60000);

// ================== A4（2026-09-10）：余额自动巡检 ==================
// 背景：余额预警此前只有手动按钮；9/3 已有计划因预算耗尽 ended，属「事后才发现」。
// 设计：服务端定时（默认 30 分钟）内部调用 /api/balance-alert，按阈值产出结构化告警，
//       结果常驻内存 + 落盘 data/balance_watch.json，供看板横幅与 /api/balance-watch 读取。
//       ⚠️ 合约广告（品专）为合约/包月结算，只做余额水位提示，**禁止**用全渠道现金日均推算可用天数。
const BALANCE_WATCH_FILE = path.join(__dirname, 'data', 'balance_watch.json');
const balanceWatch = {
  cfg: { enabled: true, intervalMs: 30 * 60 * 1000, warnYuan: 500, criticalYuan: 100 },
  last: null, lastRun: 0, runs: 0, alerts: [], errors: []
};
try {
  if (fs.existsSync(BALANCE_WATCH_FILE)) {
    const saved = JSON.parse(fs.readFileSync(BALANCE_WATCH_FILE, 'utf8'));
    if (saved && saved.cfg) Object.assign(balanceWatch.cfg, saved.cfg);
    if (saved) {
      balanceWatch.last = saved.last || null; balanceWatch.lastRun = saved.lastRun || 0;
      balanceWatch.alerts = saved.alerts || []; balanceWatch.runs = saved.runs || 0;
    }
  }
} catch (e) { /* 首次运行无文件 */ }
function saveBalanceWatch() {
  try {
    const dir = path.dirname(BALANCE_WATCH_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(BALANCE_WATCH_FILE, JSON.stringify({
      cfg: balanceWatch.cfg, last: balanceWatch.last,
      lastRun: balanceWatch.lastRun, alerts: balanceWatch.alerts, runs: balanceWatch.runs
    }));
  } catch (e) { console.error('[balance-watch] 落盘失败', e.message); }
}
async function runBalanceWatch(trigger) {
  const c = balanceWatch.cfg;
  try {
    const r = await fetch('http://127.0.0.1:' + PORT + '/api/balance-alert', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ withBurnRate: true, days: 7 })
    });
    const j = await r.json();
    if (!j || !j.success) {
      balanceWatch.errors.unshift({ at: new Date().toISOString(), trigger, message: (j && j.message) || '返回失败' });
      balanceWatch.errors = balanceWatch.errors.slice(0, 20);
      return;
    }
    const alerts = [];
    (j.accounts || []).forEach(a => {
      if (!a.ok) { alerts.push({ level: 'warning', key: a.key, label: a.label, msg: a.label + ' 余额拉取失败：' + (a.error || '未知错误') }); return; }
      // 合约广告：只看水位，不做日均推算
      if (a.key === 'brand') {
        if (a.cashYuan < c.criticalYuan) {
          alerts.push({ level: 'warning', key: a.key, label: a.label, cashYuan: a.cashYuan,
            msg: a.label + ' 现金余额仅 ' + a.cashYuan + ' 元。注：品专为合约/包月结算，此余额不代表合约可用额度，建议核对合同余额' });
        }
        return;
      }
      const avail = a.availableYuan;
      if (avail == null) return;
      if (avail <= 0) alerts.push({ level: 'info', key: a.key, label: a.label, availableYuan: avail, msg: a.label + ' 可用余额为 0（该渠道可能未启用）' });
      else if (avail < c.criticalYuan) alerts.push({ level: 'danger', key: a.key, label: a.label, availableYuan: avail, msg: a.label + ' 可用余额仅 ' + avail + ' 元（低于 ' + c.criticalYuan + ' 元红线），随时可能停投' });
      else if (avail < c.warnYuan) alerts.push({ level: 'warning', key: a.key, label: a.label, availableYuan: avail, msg: a.label + ' 可用余额 ' + avail + ' 元（低于 ' + c.warnYuan + ' 元预警线）' });
    });
    balanceWatch.last = { asOf: j.asOf, accounts: j.accounts, recharges: j.recharges, burnRate: j.burnRate };
    balanceWatch.alerts = alerts;
    balanceWatch.lastRun = Date.now();
    balanceWatch.runs++;
    balanceWatch.errors = [];
    saveBalanceWatch();
    if (alerts.length) console.log('[balance-watch] ' + trigger + ' 告警 ' + alerts.length + ' 条：' + alerts.map(a => a.msg).join(' | ').slice(0, 300));
    else console.log('[balance-watch] ' + trigger + ' 无告警');
  } catch (e) {
    balanceWatch.errors.unshift({ at: new Date().toISOString(), trigger, message: e.message });
    balanceWatch.errors = balanceWatch.errors.slice(0, 20);
    console.error('[balance-watch] ' + trigger + ' 失败:', e.message);
  }
}
if (balanceWatch.cfg.enabled) {
  setTimeout(() => runBalanceWatch('startup'), 90 * 1000);   // 启动 90 秒后首跑，避免和启动期请求抢资源
  setInterval(() => { if (balanceWatch.cfg.enabled) runBalanceWatch('timer'); }, balanceWatch.cfg.intervalMs);
}

server.listen(PORT, () => {
  // 收集本机局域网 IPv4 地址，方便同网段其他电脑访问
  const lanIPs = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of ifs[name]) {
      if (ni.family === 'IPv4' && !ni.internal) lanIPs.push(ni.address);
    }
  }
  console.log('');
  console.log('╔══════════════════════════════════════════╗');
  console.log('║   京准通自动化平台 - API代理服务启动     ║');
  console.log('╠══════════════════════════════════════════╣');
  console.log(`║   本机地址: http://localhost:${PORT}        ║`);
  console.log(`║   API代理:  http://localhost:${PORT}/api/   ║`);
  if (lanIPs.length) {
    console.log('╠══════════════════════════════════════════╣');
    console.log('║   局域网访问地址（同网段其他电脑）：    ║');
    for (const ip of lanIPs) {
      console.log(`║   http://${ip}:${PORT}` + ' '.repeat(Math.max(1, 33 - ip.length - String(PORT).length)) + '║');
    }
  }
  console.log('╠══════════════════════════════════════════╣');
  console.log('║   配置API凭证后即可对接京准通真实数据     ║');
  console.log('║   入驻入口: https://jzt.jd.com/api/index ║');
  console.log('╚══════════════════════════════════════════╝');
  console.log('');
});

// ===== 进程级健壮性（2026-12-15）=====
// 未捕获异常/拒绝：记录带时间与堆栈，不直接崩溃（由 watchdog 兜底无响应场景）
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException] ' + new Date().toISOString() + ' ' + ((err && err.stack) || err));
});
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection] ' + new Date().toISOString() + ' ' + ((reason && reason.stack) || reason));
});
// 优雅退出：停止接收新连接后退出（1.5s 内未关闭也强制退出）
let _shuttingDown = false;
function gracefulShutdown(sig) {
  if (_shuttingDown) return;
  _shuttingDown = true;
  console.log('[shutdown] 收到 ' + sig + '，停止接收新连接…');
  try { server.close(() => { console.log('[shutdown] 已关闭'); process.exit(0); }); } catch (e) {}
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
