'use strict';
/**
 * 配置层：多账号凭证 + 运行参数。
 *
 * 安全约定（硬性）：
 *   - 凭证只来自「环境变量」或「未入库的本地配置文件」，仓库内不提交任何密钥。
 *   - config/api_config.json 参考原工程的字段结构，但仓库只保留 *.example.json（占位值）。
 *   - 所有日志/报错输出必须经过 redact()，禁止把 appSecret/accessToken 打出来。
 */

const fs = require('fs');
const path = require('path');
const { ConfigError } = require('./core/errors');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_PATH = path.join(ROOT, 'config', 'api_config.json');
const SECRET_FIELDS = ['appSecret', 'accessToken', 'refreshToken'];

function envOrNull(env, key) {
  const v = env[key];
  return (v === undefined || v === '') ? null : v;
}

/** 脱敏：只留前4后4，用于日志与 doctor 输出 */
function maskSecret(v) {
  if (!v) return '未配置';
  const s = String(v);
  if (s.length <= 8) return '已配置(短)';
  return s.slice(0, 4) + '****' + s.slice(-4);
}

/** 递归脱敏对象里的密钥字段 */
function redact(obj) {
  if (Array.isArray(obj)) return obj.map(redact);
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_FIELDS.includes(k)) out[k] = maskSecret(v);
    else if (k === 'token' || k === 'apiKey') out[k] = maskSecret(v);
    else if (v && typeof v === 'object') out[k] = redact(v);
    else out[k] = v;
  }
  return out;
}

function normalizeAccount(key, raw) {
  const r = raw || {};
  return {
    key,
    label: r.name || r.label || r.pin || key,
    pin: r.pin || '',
    appKey: r.appKey || '',
    appSecret: r.appSecret || '',
    accessToken: r.accessToken || '',
    refreshToken: r.refreshToken || ''
  };
}

function readConfigFile(configPath) {
  if (!fs.existsSync(configPath)) return {};
  let txt;
  try {
    txt = fs.readFileSync(configPath, 'utf8');
  } catch (e) {
    throw new ConfigError('配置文件不可读: ' + configPath + ' (' + e.message + ')');
  }
  try {
    return JSON.parse(txt);
  } catch (e) {
    throw new ConfigError('配置文件不是合法 JSON: ' + configPath + ' (' + e.message + ')');
  }
}

/**
 * 加载多账号配置。
 * 优先级：JZT_ACCOUNTS_JSON > 配置文件 accounts；随后用单账号环境变量覆盖选中账号。
 */
function loadAccounts(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const configPath = o.configPath || envOrNull(env, 'JZT_CONFIG_FILE') || DEFAULT_CONFIG_PATH;

  let raw = {};
  const inline = envOrNull(env, 'JZT_ACCOUNTS_JSON');
  if (inline) {
    try {
      raw = JSON.parse(inline);
    } catch (e) {
      throw new ConfigError('JZT_ACCOUNTS_JSON 不是合法 JSON: ' + e.message);
    }
  } else {
    raw = readConfigFile(configPath);
  }

  const map = {};
  if (raw.accounts && typeof raw.accounts === 'object') {
    for (const [k, v] of Object.entries(raw.accounts)) map[k] = normalizeAccount(k, v);
  }
  // 兼容原工程字段：顶层 appKey/appSecret/... 视作 default 账号
  if (!Object.keys(map).length && (raw.appKey || raw.appSecret)) {
    map.default = normalizeAccount('default', raw);
  }

  const overrideKey = envOrNull(env, 'JZT_ACCOUNT_KEY');
  const current = overrideKey || raw.current || Object.keys(map)[0] || 'default';

  // 单账号环境变量覆盖（用于 CI / 密钥托管注入，不落盘）
  const single = {
    appKey: envOrNull(env, 'JZT_APP_KEY'),
    appSecret: envOrNull(env, 'JZT_APP_SECRET'),
    accessToken: envOrNull(env, 'JZT_ACCESS_TOKEN'),
    refreshToken: envOrNull(env, 'JZT_REFRESH_TOKEN'),
    pin: envOrNull(env, 'JZT_PIN')
  };
  const hasSingle = Object.values(single).some(v => v !== null);
  if (hasSingle) {
    const target = map[current] || normalizeAccount(current, {});
    map[current] = {
      ...target,
      ...Object.fromEntries(Object.entries(single).filter(([, v]) => v !== null))
    };
  }

  return { accounts: map, current, configPath, source: inline ? 'env:JZT_ACCOUNTS_JSON' : (fs.existsSync(configPath) ? 'file:' + configPath : 'none') };
}

/** 取指定账号，缺失或凭证不全时抛 ConfigError（信息里带修复指引，不含密钥） */
function requireAccount(bundle, key) {
  const accounts = (bundle && bundle.accounts) || {};
  const want = key || bundle.current;
  const acc = accounts[want];
  if (!acc) {
    const keys = Object.keys(accounts);
    throw new ConfigError(
      '找不到账号 "' + want + '"。已配置账号: ' + (keys.length ? keys.join(', ') : '（空）') +
      '。请设置 JZT_CONFIG_FILE 指向本地 api_config.json，或用 JZT_APP_KEY/JZT_APP_SECRET/... 环境变量。'
    );
  }
  const missing = [];
  if (!acc.appKey) missing.push('appKey');
  if (!acc.appSecret) missing.push('appSecret');
  if (!acc.accessToken) missing.push('accessToken');
  if (missing.length) {
    throw new ConfigError(
      '账号 "' + want + '" 缺少 ' + missing.join('/') + '。请通过环境变量（JZT_APP_KEY/JZT_APP_SECRET/JZT_ACCESS_TOKEN）' +
      '或未入库的 config/api_config.json 提供；真实凭证不入库、不写日志。'
    );
  }
  return acc;
}

/** 账号安全摘要（doctor 用） */
function describeAccounts(bundle) {
  const accounts = (bundle && bundle.accounts) || {};
  return Object.keys(accounts).map(k => {
    const a = accounts[k];
    return {
      key: k,
      label: a.label,
      pin: a.pin || '未绑定',
      appKey: maskSecret(a.appKey),
      appSecret: maskSecret(a.appSecret),
      accessToken: maskSecret(a.accessToken),
      refreshToken: maskSecret(a.refreshToken),
      ready: !!(a.appKey && a.appSecret && a.accessToken)
    };
  });
}

// ===================== 运行参数 =====================

function num(env, key, dflt) {
  const v = envOrNull(env, key);
  if (v === null) return dflt;
  const n = Number(v);
  return isFinite(n) ? n : dflt;
}

function bool(env, key, dflt) {
  const v = envOrNull(env, key);
  if (v === null) return dflt;
  return /^(1|true|yes|on)$/i.test(String(v));
}

/** 运行参数（全部可配置，便于接口联调开关） */
function loadSettings(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  return {
    transport: envOrNull(env, 'JZT_TRANSPORT') || 'http',        // http | mock
    josUrl: envOrNull(env, 'JZT_JOS_URL') || 'https://api.jd.com/routerjson',
    oauthUrl: envOrNull(env, 'JZT_OAUTH_URL') || 'https://open-oauth.jd.com/oauth2/refresh_token',
    timeoutMs: num(env, 'JZT_TIMEOUT_MS', 20000),
    ratePerSec: num(env, 'JZT_RATE_PER_SEC', 3),
    burst: num(env, 'JZT_BURST', 3),
    retryAttempts: num(env, 'JZT_RETRY_ATTEMPTS', 4),
    retryBaseDelayMs: num(env, 'JZT_RETRY_BASE_DELAY_MS', 300),
    retryMaxDelayMs: num(env, 'JZT_RETRY_MAX_DELAY_MS', 8000),
    pageSize: num(env, 'JZT_PAGE_SIZE', 200),
    clickOrOrderDay: num(env, 'JZT_CLICK_OR_ORDER_DAY', 30),   // 服务端上限 30，超限会被静默截断
    clickOrOrderCaliber: num(env, 'JZT_CLICK_OR_ORDER_CALIBER', 0),
    cpdCampaignType: num(env, 'JZT_CPD_CAMPAIGN_TYPE', 23),      // 23 = 搜索品专
    topN: num(env, 'JZT_TOP_N', 5),                              // 渠道/品类只展示消耗前五
    withCategory: bool(env, 'JZT_WITH_CATEGORY', false),
    dbPath: envOrNull(env, 'JZT_DB_PATH') || path.join(ROOT, 'data', 'jzt.db'),
    configPath: envOrNull(env, 'JZT_CONFIG_FILE') || DEFAULT_CONFIG_PATH
  };
}

module.exports = {
  ROOT,
  DEFAULT_CONFIG_PATH,
  maskSecret,
  redact,
  loadAccounts,
  requireAccount,
  describeAccounts,
  loadSettings
};
