'use strict';
/**
 * Credential-free smoke test for the 京东自动化看板 backend.
 * Boots server.js on an ephemeral port, then asserts:
 *   1. the static frontend (/) is served (HTTP 200, HTML),
 *   2. an API endpoint responds with JSON without crashing the process.
 * No live JD tokens / api_config.json required — safe to run in CI.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.CI_TEST_PORT || 18765);
const BASE = `http://127.0.0.1:${PORT}`;

function get(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('request timeout')));
  });
}

function waitForServer(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await get(`${BASE}/`);
        if (r.status === 200) return resolve();
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) return reject(new Error('server did not start in time'));
      setTimeout(tick, 400);
    };
    tick();
  });
}

test('server boots, serves index.html and exposes an API status endpoint', async () => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));

  let caught = null;
  try {
    await waitForServer();

    const home = await get(`${BASE}/`);
    assert.strictEqual(home.status, 200, 'GET / should return 200');
    assert.match(home.body, /<html/i, 'GET / should serve HTML');

    const status = await get(`${BASE}/api/wecom/status`);
    assert.ok(
      [200, 400, 401, 500].includes(status.status),
      `unexpected status ${status.status} from /api/wecom/status`,
    );
    assert.doesNotThrow(() => JSON.parse(status.body), 'API response should be valid JSON');
  } catch (e) {
    caught = e;
  } finally {
    child.kill('SIGTERM');
  }

  if (caught) {
    console.error('--- server output ---\n' + log);
    throw caught;
  }
});
