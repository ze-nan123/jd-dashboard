'use strict';
/**
 * 旧版接口注册表（只读）。
 *
 * server/api_registry.json 由 tools/gen_api_registry.py 从旧版 index.html 生成：
 *   - 注册表 298 条 → 去重 281 个方法 + 3 个运行时代理只读结构 = 284 个方法；
 *   - 写方法 98 个一律不进入清单；
 *   - 剩余 186 个只读接口供「营销 API」面板检索。
 */

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'api_registry.json');
let cache = null;

function load() {
  if (cache) return cache;
  const raw = fs.readFileSync(FILE, 'utf8');
  const data = JSON.parse(raw);
  const byMethod = new Map();
  for (const e of data.entries) byMethod.set(e.method, e);
  cache = { data, byMethod };
  return cache;
}

function meta() {
  const { data } = load();
  return Object.assign({}, data.stats, {
    generatedFrom: data.generatedFrom,
    generatedAt: data.generatedAt,
    methodsUniverse: data.stats.uniqueMethods + 3,
    writeHidden: data.stats.writeHidden,
    readEntries: data.stats.readEntries
  });
}

function modules() {
  const { data } = load();
  return data.modules.slice();
}

function list(opt) {
  const o = opt || {};
  const { data } = load();
  const q = String(o.q || '').trim().toLowerCase();
  const mod = String(o.module || '').trim();
  let rows = data.entries;
  if (mod && mod !== 'all') rows = rows.filter(e => e.module === mod);
  if (q) {
    rows = rows.filter(e =>
      e.method.toLowerCase().includes(q) ||
      String(e.desc || '').toLowerCase().includes(q) ||
      e.module.toLowerCase().includes(q));
  }
  const page = Math.max(1, parseInt(o.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(10, parseInt(o.pageSize, 10) || 20));
  const total = rows.length;
  return {
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    modules: modules(),
    stats: meta()
  };
}

function get(method) {
  const { byMethod } = load();
  return byMethod.get(String(method || '')) || null;
}

/** 站外：腾讯 / 字节 两个媒体的只读结构接口 */
function zhanwaiMethods() {
  const { data } = load();
  const zw = data.entries.filter(e => /\.rtbad\.faced\.zw\./i.test(e.method));
  const pick = (kw) => zw.filter(e => e.method.toLowerCase().includes(kw.toLowerCase()));
  const tencent = pick('tencent');
  const bytedance = pick('bytedance');
  const generic = zw.filter(e => !/tencent|bytedance/i.test(e.method));
  return { tencent, bytedance, generic, all: zw };
}

/** 行业大盘 9 个只读接口 */
function industryMethods() {
  const { data } = load();
  return data.entries.filter(e => e.module === '行业大盘');
}

module.exports = { load, meta, modules, list, get, zhanwaiMethods, industryMethods };
