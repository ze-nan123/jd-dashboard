/**
 * _jxt_token_lib.js —— 京小通 token 单一真源与同步工具（供 _jxt_auth.js / _jxt_health.js / _jxt_prefetch.js 复用）
 *
 * 背景（为什么需要这个库）：
 *   京小通 session_token 走「人工 OAuth 授权」一次性发放，接口**不返回 refresh_token、也不返回
 *   expires_in**，所以「一次授权永久有效」在机制上不存在。能做的只有三件事：
 *     ① 把 token 存放点收敛为唯一真源，杜绝「改了 A 忘了 B」；
 *     ② 把重新授权做成一条命令；
 *     ③ 把「发现失效」从被动（等日报归零）改成主动（跑日报前先探活）。
 *
 * 唯一真源：api_config.json → { jxt: { token, pin, issuedAt, note } }
 * 消费方：
 *   - server.js /api/jxt            → 直接读 api_config.json（已是真源，无需改动）
 *   - _jxt_prefetch.js              → 加载 wps_airscript_sync.js 时**内存注入** token（不改文件）
 *   - wps_airscript_sync.src.js     → 保留 __JXT_TOKEN_BEGIN__ 标记块，仅供人工查看，可为空串
 *   - wps_airscript_sync.js         → 由 build_airscript.js 从模板源生成，勿手改
 *
 * 实测寿命（2026-09 记录）：同一 token 至少存活 2026-09-01 ~ 2026-09-17 15:06（≥16 天），
 *   失效于 2026-09-17 15:07 ~ 2026-09-18 之间，指纹 = HTTP 200 + code:-6002 + 耗时 <1s。
 *   => 建议每 7 天主动重授权一次，最迟不超过 10 天。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const CONFIG_PATH = path.join(DIR, 'api_config.json');
const SRC_FILE = path.join(DIR, 'wps_airscript_sync.src.js');
const OUT_FILE = path.join(DIR, 'wps_airscript_sync.js');
const BUILD_SCRIPT = path.join(DIR, 'build_airscript.js');
const LEDGER_FILE = path.join(DIR, 'data', 'jxt_token_ledger.json');

const MARK_BEGIN = '// __JXT_TOKEN_BEGIN__';
const MARK_END = '// __JXT_TOKEN_END__';
const BLOCK_RE = /[ \t]*\/\/ __JXT_TOKEN_BEGIN__[\s\S]*?\/\/ __JXT_TOKEN_END__/;

const JXT_ENDPOINT = 'https://atoms-api.jd.com/ap-sj/conversation/event-stream/sync';
// 失效指纹：HTTP 200 + 该 code + 秒回
const CODE_EXPIRED = -6002;

// ---------- 配置读写（临时文件 + rename，避免半截文件）----------
function readConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}
function writeConfig(obj) {
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, CONFIG_PATH);
}
function getJxt() {
  const c = readConfig();
  const j = c.jxt || {};
  return { token: j.token || '', pin: j.pin || c.pin || '', issuedAt: j.issuedAt || '', note: j.note || '' };
}
/** 写入唯一真源。返回 { previousToken } */
function setJxtToken(token, pin, note) {
  const c = readConfig();
  const prev = (c.jxt && c.jxt.token) || '';
  const stamp = new Date().toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-');
  c.jxt = Object.assign({}, c.jxt || {}, {
    token: token,
    pin: pin || (c.jxt && c.jxt.pin) || c.pin || '',
    issuedAt: stamp
  });
  if (note) c.jxt.note = note;
  writeConfig(c);
  return { previousToken: prev, issuedAt: stamp };
}

// ---------- 标记块注入 ----------
function isPlaceholderToken(t) {
  return !t || /^(YOUR|TODO|PLACEHOLDER|xxx)/i.test(t) || t.length < 20;
}
function buildBlock(token) {
  return MARK_BEGIN + ' 单一真源 = api_config.json:jxt.token（_jxt_prefetch.js 运行时注入；_jxt_auth.js 写回）\n' +
    '  token: ' + JSON.stringify(token || '') + ',\n' +
    '  ' + MARK_END;
}
/**
 * 把 token 注入文本中的标记块。
 * @param {string} text 目标文本
 * @param {string} token 真实 token；传空串则写成占位空串
 * @param {boolean} keepEmpty true=文本里没标记块时静默返回原文本（不报错）
 */
function injectBlock(text, token, keepEmpty) {
  if (!BLOCK_RE.test(text)) {
    if (keepEmpty) return text;
    throw new Error('未找到 __JXT_TOKEN_BEGIN__ / __JXT_TOKEN_END__ 标记块');
  }
  return text.replace(BLOCK_RE, buildBlock(token));
}
function hasBlock(text) {
  return BLOCK_RE.test(text);
}

/**
 * 确保「脚本侧」只保留空 token 的标记块，并把 token 从脚本文件里清掉、重建产物。
 *
 * 为什么脚本里不该有真 token：
 *   ① wps_airscript_sync.js 是要粘贴进 WPS 云文档 AirScript 编辑器的，带真 token = 凭证明文进云；
 *   ② AirScript 侧本就**不发**京小通请求（fetchJxt 只读 JXT_PREFETCHED 注入表），不需要 token；
 *   ③ 真正需要 token 的只有本地 _jxt_prefetch.js，它运行时从 api_config.json 内存注入。
 *   => 于是 token 只存在 api_config.json 一处，脚本里留空占位即可，彻底消灭「三处同步」问题。
 */
function ensurePlaceholder() {
  const res = { srcBlanked: false, outBlanked: false, built: false, blockInSrc: false, blockInOut: false, buildOut: '' };

  if (fs.existsSync(SRC_FILE)) {
    const src = fs.readFileSync(SRC_FILE, 'utf8');
    if (hasBlock(src)) {
      res.blockInSrc = true;
      const cur = (src.match(/token:\s*"([^"]*)"/) || [])[1] || '';
      if (cur !== '') {
        fs.copyFileSync(SRC_FILE, SRC_FILE + '.bak_' + stamp());
        const tmp = SRC_FILE + '.tmp';
        fs.writeFileSync(tmp, injectBlock(src, ''), 'utf8');
        fs.renameSync(tmp, SRC_FILE);
        res.srcBlanked = true;
      }
    }
  }

  if (fs.existsSync(BUILD_SCRIPT)) {
    const r = spawnSync(process.execPath, [BUILD_SCRIPT], { cwd: DIR, encoding: 'utf8', timeout: 120000 });
    res.built = r.status === 0;
    res.buildOut = ((r.stdout || '') + (r.stderr || '')).trim().slice(-400);
  }

  if (fs.existsSync(OUT_FILE)) {
    const out = fs.readFileSync(OUT_FILE, 'utf8');
    if (hasBlock(out)) {
      res.blockInOut = true;
      const cur = (out.match(/token:\s*"([^"]*)"/) || [])[1] || '';
      if (cur !== '') {
        const tmp = OUT_FILE + '.tmp';
        fs.writeFileSync(tmp, injectBlock(out, ''), 'utf8');
        fs.renameSync(tmp, OUT_FILE);
        res.outBlanked = true;
      }
    }
  }
  return res;
}

/** 验证「运行时注入」链路可用：产物里有标记块，且注入后能命中 token */
function verifyInjectable(token) {
  if (!fs.existsSync(OUT_FILE)) return { ok: false, reason: '产物 wps_airscript_sync.js 不存在' };
  const out = fs.readFileSync(OUT_FILE, 'utf8');
  if (!hasBlock(out)) return { ok: false, reason: '产物缺少 __JXT_TOKEN_BEGIN__ 标记块，请运行 node build_airscript.js' };
  if (injectBlock(out, token, true).indexOf(token) === -1) return { ok: false, reason: '注入后未命中 token' };
  return { ok: true, reason: '' };
}

/** 判定路径风险等级：high = 会被实际使用 / 可能被粘贴到云端；low = 纯本地历史备份 */
function riskOf(rel) {
  const base = path.basename(rel);
  if (/^_backup/i.test(base) || /\.bak([._-]|$)/i.test(base)) return 'low';
  return 'high';
}

/**
 * 扫描**整个工作区**是否残留真 token（安全体检用）。
 *
 * 历史坑（2026-09-24 发现并修复）：旧实现只扫 wps_airscript_sync.src.js / wps_airscript_sync.js 两个文件，
 * 导致 `_wps_batch_fill/` 下 10 个**专门为粘贴到 WPS 云文档准备**的批次产物长期带着真 token 而无人报警
 * —— 那正是最该报的高危泄漏面。现改为全工作区递归扫描 + 风险分级。
 *
 * @returns {Array<{file:string,risk:'high'|'low'}>} file 为相对工作区路径
 */
function findLeakedTokens(realToken) {
  const hits = [];
  if (!realToken) return hits;
  const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.workbuddy', '.vscode', '.idea']);
  const SCAN_EXT = /\.(js|json|txt|md|csv)$/i;
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(p, depth + 1);
        continue;
      }
      if (!SCAN_EXT.test(e.name)) continue;
      // 真源本身含真 token 属正常，不作为泄漏
      if (dir === DIR && e.name === path.basename(CONFIG_PATH)) continue;
      let s;
      try { s = fs.readFileSync(p, 'utf8'); } catch (e2) { continue; }
      if (s.indexOf(realToken) === -1) continue;
      const rel = path.relative(DIR, p).replace(/\\/g, '/');
      hits.push({ file: rel, risk: riskOf(rel) });
    }
  };
  walk(DIR, 0);
  return hits;
}

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
}

/**
 * 清理高危泄漏：把高危文件里的真 token 置为空占位，并记入台账。
 *
 * 为什么不做文件备份：备份内容就是敏感凭证，备份等于把泄漏面翻倍；而这些文件
 * 本就是"应当为空占位"的产物（`_wps_batch_fill/` 可由 `_gen_batch_airscript.js` 重新生成），
 * 无回滚需求。故只写台账、不留凭证副本。
 *
 * @returns {{cleaned:string[], skipped:string[]}}
 */
function purgeLeakedTokens(realToken) {
  const res = { cleaned: [], skipped: [] };
  if (!realToken) return res;
  const hits = findLeakedTokens(realToken).filter(x => x.risk === 'high');
  for (const h of hits) {
    const abs = path.join(DIR, h.file);
    try {
      const s = fs.readFileSync(abs, 'utf8');
      if (s.indexOf(realToken) === -1) { res.skipped.push(h.file); continue; }
      const cnt = s.split(realToken).length - 1;
      const tmp = abs + '.tmp';
      fs.writeFileSync(tmp, s.split(realToken).join(''), 'utf8');
      fs.renameSync(tmp, abs);
      res.cleaned.push(h.file + '（' + cnt + ' 处）');
    } catch (e) { res.skipped.push(h.file + '（' + e.message + '）'); }
  }
  if (res.cleaned.length) {
    try { appendLedger({ event: 'purge-leak', tokenTail: String(realToken).slice(-6), files: res.cleaned }); } catch (e) { /* ignore */ }
  }
  return res;
}

// ---------- token 台账（寿命统计）----------
function readLedger() {
  try {
    const a = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8'));
    return Array.isArray(a) ? a : [];
  } catch (e) { return []; }
}
function appendLedger(rec) {
  const arr = readLedger();
  arr.push(Object.assign({ ts: new Date().toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-') }, rec));
  fs.mkdirSync(path.dirname(LEDGER_FILE), { recursive: true });
  const tmp = LEDGER_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(arr, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, LEDGER_FILE);
  return arr.length;
}
/** 从台账推算实测寿命（天）：取最近一次 expired 记录与它对应的 issuedAt 之差 */
function estimateLifeDays() {
  const arr = readLedger();
  for (let i = arr.length - 1; i >= 0; i--) {
    const r = arr[i];
    if (r.event === 'expired' && r.issuedAt) {
      const a = Date.parse(String(r.issuedAt).replace(/-/g, '/'));
      const b = Date.parse(String(r.ts).replace(/-/g, '/'));
      if (!isNaN(a) && !isNaN(b) && b > a) return { days: Math.round((b - a) / 86400000 * 10) / 10, from: r.issuedAt, to: r.ts };
    }
  }
  return null;
}
/** token 已发放天数（未知返回 null） */
function ageDays() {
  const { issuedAt } = getJxt();
  if (!issuedAt) return null;
  const a = Date.parse(String(issuedAt).replace(/-/g, '/'));
  if (isNaN(a)) return null;
  return Math.round((Date.now() - a) / 86400000 * 10) / 10;
}

// ---------- 探活 ----------
/**
 * 用给定 token 打一次京小通。
 * 用最短问法即可判定存活：失效时网关**秒回** code:-6002（不会走模型），
 * 存活时返回 code:1（耗时视问法而定，短问法通常数秒）。
 * @returns {Promise<{alive:boolean, code:number|null, msg:string, ms:number, http:number, answer:string}>}
 */
async function probe(token, query, timeoutMs) {
  const q = query || '你好';
  const t0 = Date.now();
  let http = 0, json = null, err = '';
  // 手动 AbortController + finally 清定时器：AbortSignal.timeout 的悬挂定时器 + undici 长连接
  // 在 Windows 上配合 process.exit() 会触发 libuv 断言（UV_HANDLE_CLOSING），故此处显式收敛。
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs || 100000);  // 2026-11-20: 30s -> 100s (JXT latency 22~74s measured; 30s caused false aborted)
  try {
    const r = await fetch(JXT_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': token,
        'loginMode': '10',
        'siteId': '0'
      },
      body: JSON.stringify({ query: q, reqType: '43' }),
      signal: ac.signal
    });
    http = r.status;
    const text = await r.text();
    try { json = JSON.parse(text); } catch (e) { err = text.slice(0, 120); }
  } catch (e) {
    err = (e && e.message) || String(e);
  } finally {
    clearTimeout(timer);
  }
  const ms = Date.now() - t0;
  const code = json ? json.code : null;
  // 失效指纹：HTTP 200 + code -6002 + 秒回
  const expiredFast = json && code === CODE_EXPIRED && ms < 5000;
  const alive = !!(json && code === 1);
  return {
    alive: alive,
    expired: !!expiredFast,
    code: code,
    msg: (json && json.msg) || err || '',
    ms: ms,
    http: http,
    answer: (json && json.data && json.data.answer) ? String(json.data.answer) : ''
  };
}

const REAUTH_URL = 'https://oauth.jd.com/oauth/authorize?response_type=code&client_id=4D7B0643B2B9F421C7C3CA70AE2E1C9D&redirect_uri=https%3A%2F%2Fadssvc.jd.com%2FskillAuth%2F%23%2FskillAuth';

module.exports = {
  DIR, CONFIG_PATH, SRC_FILE, OUT_FILE, BUILD_SCRIPT, LEDGER_FILE,
  MARK_BEGIN, MARK_END, JXT_ENDPOINT, CODE_EXPIRED, REAUTH_URL,
  readConfig, writeConfig, getJxt, setJxtToken,
  isPlaceholderToken, injectBlock, hasBlock, buildBlock,
  ensurePlaceholder, verifyInjectable, findLeakedTokens, riskOf, purgeLeakedTokens,
  readLedger, appendLedger, estimateLifeDays, ageDays,
  probe
};
