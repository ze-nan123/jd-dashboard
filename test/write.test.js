'use strict';
/**
 * 批 4：写回能力 · 默认全关。覆盖四层拒绝、参数越界、幂等、回读与审计落库。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const repo = require('../jzt-pipeline/src/store/repo');
const { loadConfig } = require('../server/config');
const { openWritableDb, openReadonlyDb } = require('../server/store');
const store = require('../server/store');
const writeGuard = require('../server/write_guard');
const proxy = require('../server/legacy_proxy');

const ACCOUNT = 'write-test';
const RUN = 'RUN-WRITE-1';
const KEYWORD_ID = RUN + '|keyword|p1|测试词|bid';
const BUDGET_ID = RUN + '|budget|p2||dayBudget';
const CREATIVE_ID = RUN + '|creative|p3||delete';

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-test-'));
  const dbPath = path.join(dir, 'jzt.db');
  const db = openWritableDb(dbPath);
  repo.upsertAccount(db, { key: ACCOUNT, label: 'test' });
  store.replaceAutoSuggestions(db, RUN, ACCOUNT, [
    {
      id: KEYWORD_ID, runId: RUN, bizDate: '2026-12-15', kind: 'keyword', planId: 'p1',
      planName: '计划一', object: '测试词', field: 'bid', cur: 1, sug: 1.2, valueUnit: '元',
      metricLabel: '出价', status: 'pending', guardOk: true,
      payload: { keywordId: '9001', adgroupId: '8001' }
    },
    {
      id: BUDGET_ID, runId: RUN, bizDate: '2026-12-15', kind: 'budget', planId: 'p2',
      planName: '计划二', cur: 500, sug: 600, valueUnit: '元',
      metricLabel: '日预算', status: 'pending', guardOk: true,
      payload: { campaignId: 'p2' }
    },
    {
      id: CREATIVE_ID, runId: RUN, bizDate: '2026-12-15', kind: 'creative', planId: 'p3',
      planName: '计划三', object: '创意一', status: 'pending', guardOk: true,
      payload: { materialId: 'm1' }
    }
  ]);
  return { dir, dbPath, db };
}

function cfg() {
  return Object.assign({}, loadConfig({}), { accountKey: ACCOUNT });
}

function keywordReq(over) {
  return Object.assign({
    suggestionId: KEYWORD_ID,
    capability: 'keyword',
    method: 'jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2',
    params: {
      param1: [{ id: 9001, adGroupId: 8001, keywordPrice: 1.2, keywordMobilePrice: 1.2 }],
      param2: { authType: '0' }
    },
    dryRun: false,
    readbackMethod: 'group.query',
    readbackParams: { campaignId: 1 }
  }, over || {});
}

function fakeClient() {
  const calls = [];
  let reads = 0;
  return {
    calls,
    async call(method, params) {
      calls.push({ method, params });
      if (method.endsWith('group.query')) {
        reads++;
        return { data: { value: reads === 1 ? 1 : 1.2, read: reads }, raw: {} };
      }
      return { data: { success: true, code: '1', msg: 'ok' }, raw: {} };
    }
  };
}

test('批 4 L1：JZT_WRITE_ENABLED 默认 0，所有写请求直接 rejected 并落审计', async () => {
  const { dir, db, dbPath } = makeDb();
  try {
    const client = fakeClient();
    const preview = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env: {}, body: keywordReq({ dryRun: true }), client, ip: '127.0.0.1'
    });
    assert.equal(preview.status, 200, 'L1 关闭仍允许预演查看 diff');
    assert.equal(preview.body.confirmToken, null, 'L1 关闭不签发 token');
    assert.equal(preview.body.writeDisabled.layer, 'L1');

    const r = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env: {}, body: keywordReq(), client, ip: '127.0.0.1'
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.rejected, true);
    assert.equal(r.body.layer, 'L1');
    assert.equal(client.calls.length, 0, 'L1 关闭不得调用任何写接口');
    const audit = db.prepare("SELECT * FROM write_audit WHERE account_key = ? AND decision = 'rejected'").all(ACCOUNT);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].layer, 'L1');
    assert.equal(audit[0].dry_run, 0);

    const closed = openReadonlyDb(dbPath);
    const st = writeGuard.status(closed, cfg(), {});
    assert.equal(st.writeEnabled, false);
    assert.equal(st.capabilityEnabled, false);
    assert.ok(st.capabilities.every(c => c.enabled === false));
    closed.close();
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 4 L2：能力开关默认 false；预演可看，真实写 403', async () => {
  const { dir, db } = makeDb();
  try {
    const env = { JZT_WRITE_ENABLED: '1' };
    const client = fakeClient();
    const preview = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ dryRun: true }), client
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.dryRun, true);
    assert.equal(preview.body.confirmToken, null, 'L2 关闭不签发 token');
    assert.equal(preview.body.writeDisabled.layer, 'L2');
    assert.ok(preview.body.diff.readable.includes('1.00'));
    assert.equal(client.calls.length, 0);

    const real = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq(), client
    });
    assert.equal(real.status, 403);
    assert.equal(real.body.layer, 'L2');
    assert.equal(client.calls.length, 0);

    const st = writeGuard.status(db, cfg(), env);
    assert.equal(st.writeEnabled, true);
    assert.equal(st.capabilityEnabled, false);
    assert.ok(st.capabilities.every(c => c.enabled === false));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 4 L3：dryRun 默认 true，未显式 false 一律预演', async () => {
  const { dir, db } = makeDb();
  try {
    store.setWriteCapability(db, ACCOUNT, 'keyword', true);
    const client = fakeClient();
    const body = keywordReq();
    delete body.dryRun;
    const r = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env: { JZT_WRITE_ENABLED: '1' }, body, client
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.dryRun, true);
    assert.ok(r.body.confirmToken, 'L1+L2 开启时预演应签发 token');
    assert.equal(client.calls.length, 0, 'L3 默认预演不能调用写接口');

    const audit = db.prepare('SELECT decision FROM write_audit WHERE account_key = ? ORDER BY rowid DESC').get(ACCOUNT);
    assert.equal(audit.decision, 'preview');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 4 L4：一次性 token 24 小时；无 token 拒绝，用后失效', async () => {
  const { dir, db } = makeDb();
  try {
    store.setWriteCapability(db, ACCOUNT, 'keyword', true);
    const env = { JZT_WRITE_ENABLED: '1' };
    const client = fakeClient();
    const preview = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ dryRun: true }), client
    });
    const token = preview.body.confirmToken;
    assert.ok(token);

    const noToken = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq(), client
    });
    assert.equal(noToken.status, 403);
    assert.equal(noToken.body.layer, 'L4');

    const written = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ token }), client
    });
    assert.equal(written.status, 200);
    assert.equal(written.body.decision, 'written');
    assert.equal(written.body.dryRun, false);
    assert.equal(written.body.readbackOk, true, '写后回读应检测到变化');
    assert.equal(client.calls.filter(x => !x.method.endsWith('group.query')).length, 1, '只调用一次写接口');

    const row = db.prepare('SELECT * FROM write_audit WHERE id = ?').get(written.body.auditId);
    assert.equal(row.decision, 'written');
    assert.equal(row.readback_ok, 1);
    assert.ok(row.snapshot_before && row.snapshot_after);
    assert.ok(row.jd_response);

    // 换一个幂等 key 复用同一 token：必须被 L4 拒绝（token 已用）
    const reuse = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env,
      body: keywordReq({ token, idemKey: 'another-idem-key' }), client
    });
    assert.equal(reuse.status, 403);
    assert.equal(reuse.body.layer, 'L4');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 4 参数深度扫描：出价 0.01~100、预算 1~5,000,000', async () => {
  const { dir, db } = makeDb();
  try {
    store.setWriteCapability(db, ACCOUNT, 'keyword', true);
    store.setWriteCapability(db, ACCOUNT, 'budget', true);
    const env = { JZT_WRITE_ENABLED: '1' };
    const client = fakeClient();

    const bidLow = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env,
      body: keywordReq({
        params: { param1: [{ id: 9001, adGroupId: 8001, keywordPrice: 0.001, keywordMobilePrice: 1 }], param2: { authType: '0' } }
      }),
      client
    });
    assert.equal(bidLow.status, 400);
    assert.equal(bidLow.body.layer, 'scan');

    const bidHigh = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env,
      body: keywordReq({
        params: { param1: [{ id: 9001, adGroupId: 8001, keywordPrice: 100.01, keywordMobilePrice: 1 }], param2: { authType: '0' } }
      }),
      client
    });
    assert.equal(bidHigh.status, 400);
    assert.equal(bidHigh.body.layer, 'scan');

    const budgetReq = {
      suggestionId: BUDGET_ID, capability: 'budget',
      method: 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatebudget.v2',
      params: { data: { id: 2, dayBudget: 5000001 }, system: { authType: '0' } },
      dryRun: false
    };
    const budgetBad = await writeGuard.guardedWrite({ db, accountKey: ACCOUNT, env, body: budgetReq, client });
    assert.equal(budgetBad.status, 400);
    assert.equal(budgetBad.body.layer, 'scan');
    assert.equal(client.calls.length, 0, '参数越界不得调用写接口');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 4 幂等：同一 key 30 分钟内只真实写一次', async () => {
  const { dir, db } = makeDb();
  try {
    store.setWriteCapability(db, ACCOUNT, 'keyword', true);
    const env = { JZT_WRITE_ENABLED: '1' };
    const client = fakeClient();
    const idemKey = 'idem-keyword-1';
    const preview = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ dryRun: true }), client
    });
    const token = preview.body.confirmToken;
    const first = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ token, idemKey }), client
    });
    assert.equal(first.status, 200);
    assert.equal(first.body.decision, 'written');
    const second = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ token, idemKey }), client
    });
    assert.equal(second.status, 200);
    assert.equal(second.body.idempotent, true);
    assert.equal(second.body.decision, 'idempotent');
    assert.equal(client.calls.filter(x => !x.method.endsWith('group.query')).length, 1, '重复请求不得二次写');
    const idem = db.prepare('SELECT COUNT(*) AS n FROM write_audit WHERE decision = ?').get('idempotent');
    assert.equal(idem.n, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 4 硬编码拒绝：deleteByMaterialId / 全站 / 站外 连预演都不给', async () => {
  const { dir, db } = makeDb();
  try {
    store.setWriteCapability(db, ACCOUNT, 'keyword', true);
    store.setWriteCapability(db, ACCOUNT, 'budget', true);
    const env = { JZT_WRITE_ENABLED: '1' };
    const client = fakeClient();

    const creative = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: {
        suggestionId: CREATIVE_ID, capability: 'keyword', dryRun: true,
        method: 'jingdong.ads.dsp.material.openapi.deleteByMaterialId',
        params: { data: { materialId: 1 } }
      }, client
    });
    assert.equal(creative.status, 403);
    assert.equal(creative.body.layer, 'hardcode');

    const zhanwai = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: {
        capability: 'budget', dryRun: true,
        method: 'jingdong.ads.dsp.rtbad.faced.campaign.updateCampaignBudget',
        params: { data: { campaignId: 1, dayBudget: 100 } }
      }, client
    });
    assert.equal(zhanwai.status, 403);
    assert.equal(zhanwai.body.layer, 'hardcode');

    assert.equal(client.calls.length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 4 审计：预演 / 拒绝 / 幂等 / 写入全量落 write_audit', async () => {
  const { dir, db } = makeDb();
  try {
    store.setWriteCapability(db, ACCOUNT, 'keyword', true);
    const env = { JZT_WRITE_ENABLED: '1' };
    const client = fakeClient();
    const preview = await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ dryRun: true }), client
    });
    await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ suggestions: 1 }), client
    });
    await writeGuard.guardedWrite({
      db, accountKey: ACCOUNT, env, body: keywordReq({ token: preview.body.confirmToken }), client
    });
    const stats = store.writeAuditStats(db, ACCOUNT);
    assert.ok(stats.total >= 3);
    assert.ok(stats.preview >= 1);
    assert.ok(stats.rejected >= 1);
    assert.equal(stats.written, 1);
    const rows = store.listWriteAudit(db, ACCOUNT, { limit: 20 });
    assert.ok(rows.every(x => x.id && x.decision));
    assert.ok(rows.some(x => x.diff && x.diff.readable));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 4 /api/call 写方法黑名单：人群溢价与创意删除显式拒绝', () => {
  assert.throws(
    () => proxy.normalizeMethod('jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2'),
    /write\/guarded/
  );
  assert.throws(
    () => proxy.normalizeMethod('jingdong.ads.dsp.material.openapi.deleteByMaterialId'),
    /write\/guarded/
  );
  assert.equal(proxy.isReadMethod('jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2'), false);
});

test('批 4 定时任务只产清单：扫描脚本不引用写回模块', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'automation_scan.js'), 'utf8');
  assert.ok(!/write_guard|write\/guarded|guardedWrite/.test(src));
  assert.ok(/只产出清单|只产清单/.test(src));
});

test('批 4 HTTP：默认全关、状态接口、写请求 403、建议状态接口', async () => {
  const { dir, dbPath, db } = makeDb();
  const port = 8897;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server', 'server.js')], {
    env: Object.assign({}, process.env, {
      DASH_DB_PATH: dbPath, DASH_PORT: String(port), JZT_WRITE_ENABLED: '0',
      DASH_ACCOUNT_KEY: ACCOUNT
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const base = 'http://127.0.0.1:' + port;
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(base + '/api/health');
        if (r.ok) { ready = true; break; }
      } catch (e) { /* wait */ }
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(ready, 'server should start');

    const status = await fetch(base + '/api/write/status').then(r => r.json());
    assert.equal(status.writeEnabled, false);
    assert.equal(status.capabilityEnabled, false);
    assert.ok(status.capabilities.every(c => c.enabled === false));
    assert.equal(status.defaultState, 'all-off');

    const write = await fetch(base + '/api/write/guarded', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(keywordReq())
    });
    assert.equal(write.status, 403);
    const writeBody = await write.json();
    assert.equal(writeBody.layer, 'L1');

    const edit = await fetch(base + '/api/legacy/automation/suggestion-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: KEYWORD_ID, action: 'edit', value: 1.35, note: 'test' })
    });
    assert.equal(edit.status, 200);
    const editBody = await edit.json();
    assert.equal(editBody.success, true);
    assert.equal(editBody.decision, 'edited');
    assert.equal(editBody.editedValue, 1.35);

    const reject = await fetch(base + '/api/legacy/automation/suggestion-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: KEYWORD_ID, action: 'reject' })
    });
    assert.equal(reject.status, 200);
    const rejectBody = await reject.json();
    assert.equal(rejectBody.decision, 'rejected');

    const oldPath = await fetch(base + '/api/legacy/automation/suggestions', { method: 'POST' });
    assert.equal(oldPath.status, 405);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 200));
    try { db.close(); } catch (e) { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
