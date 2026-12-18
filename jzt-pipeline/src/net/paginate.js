'use strict';
/**
 * 分页：游标 + 去重，不设默认页数上限。
 *
 * 背景（代码评审结论）：原实现 for (page = 1; page <= 20/40) 硬编码上限，
 * 月度累计超过上限会**静默缺数**。这里改为：
 *   - 无默认页数上限（safetyMaxPages 仅作死循环保护，触发是**抛错**而不是截断）
 *   - 以「本页是否带来新行」为游标：全是重复行即视为游标耗尽，停止
 *   - 跨页按业务主键去重（同一条记录被相邻页重复返回时只计一次）
 */

const { PaginationOverflowError } = require('../core/errors');

const DEFAULT_SAFETY_MAX_PAGES = 5000;

/**
 * @param {object} opts
 * @param {function(number):Promise<Array>} opts.fetchPage 取第 page 页（1-based）的行数组
 * @param {number} opts.pageSize 每页请求条数（用于判断短页）
 * @param {function(row):string} [opts.dedupeKey] 行去重键
 * @param {number} [opts.safetyMaxPages] 死循环保护（默认 5000，触发抛错）
 * @param {number} [opts.maxRows] 调用方显式上限（默认不限制）
 * @param {function} [opts.onPage] 每页回调观测
 */
async function fetchAllPages(opts) {
  const o = opts || {};
  if (typeof o.fetchPage !== 'function') throw new Error('[paginate] 缺少 fetchPage');
  const pageSize = o.pageSize > 0 ? o.pageSize : 200;
  const safetyMaxPages = o.safetyMaxPages > 0 ? o.safetyMaxPages : DEFAULT_SAFETY_MAX_PAGES;
  const keyFn = o.dedupeKey || (row => JSON.stringify(row));
  const seen = new Set();
  const rows = [];
  let duplicates = 0;
  let pages = 0;
  let rawRows = 0;
  let stopReason = 'unknown';

  for (let page = 1; ; page++) {
    if (page > safetyMaxPages) {
      throw new PaginationOverflowError(
        '[paginate] 页数超过安全上限 ' + safetyMaxPages + '，已中止（不静默截断）。' +
        '请检查 pageSize 或被接口忽略分页参数的可能。',
        { pages, rows: rows.length, safetyMaxPages }
      );
    }
    const pageRows = await o.fetchPage(page);
    pages = page;
    rawRows += pageRows.length;
    if (o.onPage) o.onPage({ page, count: pageRows.length, total: rows.length });

    if (!pageRows.length) { stopReason = 'empty-page'; break; }

    let fresh = 0;
    for (const row of pageRows) {
      const k = keyFn(row);
      if (seen.has(k)) { duplicates++; continue; }
      seen.add(k);
      rows.push(row);
      fresh++;
      if (o.maxRows && rows.length >= o.maxRows) { stopReason = 'max-rows'; break; }
    }

    if (stopReason === 'max-rows') break;
    if (fresh === 0) { stopReason = 'cursor-exhausted'; break; }
    if (pageRows.length < pageSize) { stopReason = 'short-page'; break; }
  }

  return { rows, pages, rawRows, duplicates, stopReason, truncated: false };
}

module.exports = { fetchAllPages, DEFAULT_SAFETY_MAX_PAGES };
