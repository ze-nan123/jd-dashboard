'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const store = require('../server/store');

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jzt-update-'));
  const db = store.openWritableDb(path.join(dir, 'jzt.db'));
  db.close();
  return { dir, dbPath: path.join(dir, 'jzt.db') };
}

async function waitOk(base) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) return true;
    } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}

async function withServer(extraEnv, fn) {
  const { dir, dbPath } = makeDb();
  const port = 8897;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server', 'server.js')], {
    env: Object.assign({}, process.env, { DASH_DB_PATH: dbPath, DASH_PORT: String(port) }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const base = 'http://127.0.0.1:' + port;
  try {
    assert.ok(await waitOk(base), '服务应启动');
    await fn(base);
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('检查更新：未配置更新源时明确返回 configured=false，不造假版本', async () => {
  await withServer({ JZT_UPDATE_FEED_URL: '' }, async base => {
    const d = await fetch(base + '/api/update/check').then(r => r.json());
    assert.equal(d.configured, false);
    assert.equal(d.current, require('../version.json').version.replace(/^v/, ''));
    assert.match(d.message, /未配置更新源/);
    assert.ok(!d.latest, '未配置时不得返回 latest');
  });
});

test('检查更新：配置更新源后发现新版本，并能下载到同域更新包', async () => {
  const feedPort = 8898;
  const payload = Buffer.from('PK-test-update-package');
  const feed = http.createServer((req, res) => {
    if (req.url === '/update.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        version: '99.0.0',
        url: 'http://127.0.0.1:' + feedPort + '/jzt-update-v99.0.0.zip',
        notes: '测试更新'
      }));
      return;
    }
    if (req.url === '/jzt-update-v99.0.0.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': payload.length });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(r => feed.listen(feedPort, '127.0.0.1', r));
  try {
    await withServer({ JZT_UPDATE_FEED_URL: 'http://127.0.0.1:' + feedPort + '/update.json' }, async base => {
      const d = await fetch(base + '/api/update/check').then(r => r.json());
      assert.equal(d.configured, true);
      assert.equal(d.latest, '99.0.0');
      assert.equal(d.hasUpdate, true);

      const dl = await fetch(base + '/api/update/download');
      assert.equal(dl.status, 200);
      assert.equal(dl.headers.get('content-type'), 'application/zip');
      assert.match(dl.headers.get('content-disposition'), /jzt-update-v99\.0\.0\.zip/);
      const buf = Buffer.from(await dl.arrayBuffer());
      assert.deepEqual(buf, payload);
    });
  } finally {
    await new Promise(r => feed.close(r));
  }
});

test('检查更新：更新源不可达时返回 502 与原因，不返回假版本', async () => {
  await withServer({ JZT_UPDATE_FEED_URL: 'http://127.0.0.1:8896/update.json' }, async base => {
    const r = await fetch(base + '/api/update/check');
    assert.equal(r.status, 502);
    const d = await r.json();
    assert.match(d.message, /检查更新失败/);
    assert.ok(!d.latest);
  });
});
