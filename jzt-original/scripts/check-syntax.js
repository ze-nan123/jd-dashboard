#!/usr/bin/env node
'use strict';
/**
 * CI build gate for the 京东自动化看板.
 * This repo has NO bundler/framework — the "frontend" is a prebuilt static
 * index.html and the backend is a single server.js (raw http). So "build"
 * means: prove every shipped .js file parses.
 *
 * We compile each file with vm.Script (parse-only, no execution) instead of
 * shelling out to `node --check`. This is cross-platform, fast, and avoids a
 * Windows file-lock quirk when spawning the running node binary synchronously.
 *
 * Scope: server.js + everything under scripts/ and tests/.
 * Scratch files (_*.js at repo root) are dev throwaways and excluded.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.workbuddy', '__pycache__', 'data',
  '明细', '月报', '周报', '自营', 'docker部署',
  '报表中心_files', '推广管理-商品-品牌追击-关键词_files',
  '推广管理-商品-常规推广-关键词_files', '推广管理-商品-新品推广_files',
  '营销API-最新动态_files',
]);

const candidates = [path.join(ROOT, 'server.js')];

function collect(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('_') || SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      collect(full);
    } else if (e.isFile() && e.name.endsWith('.js')) {
      candidates.push(full);
    }
  }
}
collect(path.join(ROOT, 'scripts'));
collect(path.join(ROOT, 'tests'));

let failed = 0;
for (const f of candidates) {
  const rel = path.relative(ROOT, f);
  try {
    const code = fs.readFileSync(f, 'utf8');
    // Compile-only: parses for syntax errors without executing (no require resolution).
    new vm.Script(code, { filename: rel, displayErrors: true });
    console.log('  OK   ' + rel);
  } catch (err) {
    failed++;
    console.error('  FAIL ' + rel);
    console.error('  ' + String(err.message || err).split('\n').slice(0, 3).join('\n  '));
  }
}

if (failed) {
  console.error(`\n✗ ${failed} file(s) failed the syntax check.`);
  process.exit(1);
}
console.log(`\n✓ All ${candidates.length} JS file(s) passed the syntax check.`);
