'use strict';
/**
 * CLI 单测：dry-run 可用、配置自检可用、密钥绝不外泄。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'src', 'cli.js');
const NODE_ARGS = ['--disable-warning=ExperimentalWarning', CLI];

const FAKE_SECRET = 'SUPER_SECRET_VALUE_123456';
const FAKE_TOKEN = 'ACCESS_TOKEN_VALUE_abcdef';

function accountsEnv(overrides) {
  return JSON.stringify({
    current: 'default',
    accounts: {
      default: {
        name: '测试品牌店',
        appKey: 'APPKEY_1234567890',
        appSecret: FAKE_SECRET,
        accessToken: FAKE_TOKEN,
        refreshToken: 'REFRESH_TOKEN_zzz',
        pin: '测试品牌店'
      },
      acc_second: {
        name: '测试自营店',
        appKey: 'APPKEY_2',
        appSecret: 'SECOND_SECRET_VALUE_999',
        accessToken: 'SECOND_TOKEN_VALUE_999',
        pin: '测试自营店'
      }
    },
    ...(overrides || {})
  });
}

function runCli(args, env) {
  return spawnSync(process.execPath, NODE_ARGS.concat(args), {
    encoding: 'utf8',
    timeout: 60000,
    env: Object.assign({}, process.env, env || {})
  });
}

test('doctor：输出配置摘要，但绝不泄露密钥原文', () => {
  const res = runCli(['doctor'], { JZT_ACCOUNTS_JSON: accountsEnv(), JZT_CONFIG_FILE: '' });
  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout + res.stderr;
  assert.ok(out.includes('测试品牌店'));
  assert.ok(out.includes('账号 acc_second'), '多账号都要列出');
  assert.ok(!out.includes(FAKE_SECRET), 'appSecret 不得出现在输出里');
  assert.ok(!out.includes(FAKE_TOKEN), 'accessToken 不得出现在输出里');
  assert.ok(out.includes('SUPE****3456'), '密钥应脱敏展示');
  assert.ok(out.includes('campaignType=23'), '品专口径应显式可见');
  assert.ok(out.includes('256 是站外广告'), '避免再次把品专错配到 256');
});

test('doctor：没有配置任何账号时以非 0 退出并给出修复指引', () => {
  const res = runCli(['doctor'], { JZT_ACCOUNTS_JSON: '{"accounts":{}}', JZT_CONFIG_FILE: path.join(os.tmpdir(), '__nope__.json') });
  assert.equal(res.status, 1);
  assert.match(res.stdout, /未配置/);
  assert.match(res.stdout, /JZT_APP_KEY/);
});

test('monthly --dry-run：全链路可跑（mock 传输），不落盘、输出 TOP5 + 品专', () => {
  const tmpDb = path.join(os.tmpdir(), 'jzt-dryrun-' + Date.now() + '.db');
  const res = runCli(['monthly', '--month', '2026-11', '--dry-run', '--json'], {
    JZT_ACCOUNTS_JSON: accountsEnv(),
    JZT_DB_PATH: tmpDb,
    JZT_CONFIG_FILE: ''
  });
  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout;
  assert.match(out, /渠道消耗 TOP5/);
  assert.match(out, /搜索快车/);
  assert.match(out, /品专（独立呈现/);
  assert.match(out, /"cpdExcludedFromRanking": true/);
  assert.match(out, /"caliber": "clickOrOrderDay=30/);
  assert.ok(!fs.existsSync(tmpDb), 'dry-run 不允许写真实库');
});

test('collect --dry-run：单日采集跑通且不落盘', () => {
  const tmpDb = path.join(os.tmpdir(), 'jzt-dryrun-day-' + Date.now() + '.db');
  const res = runCli(['collect', '--date', '2026-12-15', '--dry-run'], {
    JZT_ACCOUNTS_JSON: accountsEnv(),
    JZT_DB_PATH: tmpDb,
    JZT_CONFIG_FILE: ''
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /\[collect\] 2026-12-15 ok/);
  assert.ok(!fs.existsSync(tmpDb));
});

test('CLI：缺少必要参数时给出用法并以非 0 退出', () => {
  const res = runCli(['collect', '--dry-run'], {
    JZT_ACCOUNTS_JSON: accountsEnv(),
    JZT_CONFIG_FILE: ''
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr + res.stdout, /--date|--from|--month/);
});
