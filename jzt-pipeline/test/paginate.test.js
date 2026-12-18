'use strict';
/**
 * 分页单测：重点验证「没有硬编码页数上限」以及游标/去重收敛。
 * 原实现 for (page<=20/40) 会在月度累计静默缺数，这里必须证明不会。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchAllPages } = require('../src/net/paginate');
const { PaginationOverflowError } = require('../src/core/errors');

function makeSource(total, pageSize) {
  const all = Array.from({ length: total }, (_, i) => ({ id: i + 1 }));
  return async page => all.slice((page - 1) * pageSize, page * pageSize);
}

test('分页：60 页（12000 行）全部取回，不受 20/40 页上限影响', async () => {
  const pageSize = 200;
  const res = await fetchAllPages({
    pageSize,
    fetchPage: makeSource(12000, pageSize)
  });
  assert.equal(res.rows.length, 12000);
  assert.equal(res.pages, 61); // 第 61 页为空 → 正常收敛
  assert.equal(res.stopReason, 'empty-page');
  assert.equal(res.truncated, false);
  assert.equal(res.duplicates, 0);
});

test('分页：相邻页重复返回同一行时不重复计数', async () => {
  // 第 1 页 1..3，第 2 页 3..5（重复 3），第 3 页 5..6
  const pages = [[1, 2, 3], [3, 4, 5], [5, 6]];
  const res = await fetchAllPages({
    pageSize: 3,
    dedupeKey: row => String(row.id),
    fetchPage: async page => (pages[page - 1] || []).map(id => ({ id }))
  });
  assert.deepEqual(res.rows.map(r => r.id), [1, 2, 3, 4, 5, 6]);
  assert.equal(res.duplicates, 2);
});

test('分页：接口忽略 page 参数时，靠「无新行」判定游标耗尽并停止', async () => {
  const samePage = Array.from({ length: 50 }, (_, i) => ({ id: i }));
  let calls = 0;
  const res = await fetchAllPages({
    pageSize: 50,
    dedupeKey: row => String(row.id),
    fetchPage: async () => { calls++; return samePage; }
  });
  assert.equal(res.rows.length, 50);
  assert.equal(res.stopReason, 'cursor-exhausted');
  assert.equal(calls, 2, '发现整页重复后应立刻停止，不再空转');
});

test('分页：安全上限被触发时抛错（不静默截断）', async () => {
  let n = 0;
  await assert.rejects(
    () => fetchAllPages({
      pageSize: 2,
      safetyMaxPages: 3,
      fetchPage: async () => [{ id: ++n }, { id: ++n }]
    }),
    err => {
      assert.ok(err instanceof PaginationOverflowError);
      assert.match(err.message, /安全上限/);
      return true;
    }
  );
});

test('分页：短页即收敛', async () => {
  const res = await fetchAllPages({
    pageSize: 100,
    fetchPage: async page => (page === 1 ? Array.from({ length: 37 }, (_, i) => ({ id: i })) : [])
  });
  assert.equal(res.rows.length, 37);
  assert.equal(res.pages, 1);
  assert.equal(res.stopReason, 'short-page');
});

test('分页：调用方显式 maxRows 才截断（默认不限制）', async () => {
  const res = await fetchAllPages({
    pageSize: 10,
    maxRows: 15,
    fetchPage: makeSource(100, 10)
  });
  assert.equal(res.rows.length, 15);
  assert.equal(res.stopReason, 'max-rows');
});
