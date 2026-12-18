/**
 * _jxt_reauth_browser.js —— 京小通 token 自动续期（常驻浏览器 profile，零 npm 依赖）
 *
 * 为什么需要它：
 *   京小通 session_token **没有 refresh_token**，只能靠重走 OAuth 授权链接换新。手工流程要
 *   「登录京准通 → 打开授权链接 → 复制页面上的 session_token → 粘到命令行」，每 1~2 周一次。
 *   但授权结果页（adssvc.jd.com/skillAuth）本身只是把 session_token 显示在页面上 —— 只要浏览器
 *   profile 里的京东 SSO 登录态还在，访问该链接就能**静默**续期。京东 SSO 登录态通常比
 *   session_token 活得久（数周~数月），于是人工介入频率可以从「每 2 周」降到「几乎不用」。
 *
 * 实测补充（2026-09-24）：重新授权后拿回的 token **值与旧 token 完全相同**（36 位不变）。
 *   说明 token 串对「同一 app + 同一账号」是稳定的，失效是**服务端侧会话被回收**，
 *   重走一次授权链接即可让它复活。因此本脚本的核心价值是「保活 SSO + 定期回访授权链接」，
 *   而不只是「换个新 token 串」。
 *
 * 实现：零依赖。用 Node 内置 WebSocket 直连 Edge/Chrome 的 remote-debugging-port（CDP 协议），
 *       不需要 puppeteer / playwright（本机也未安装）。
 *
 * 用法：
 *   node _jxt_reauth_browser.js                    # 有头模式（默认自动挑浏览器，Edge 优先）
 *   node _jxt_reauth_browser.js --browser chrome   # 指定谷歌浏览器
 *   node _jxt_reauth_browser.js --headless         # 无头模式：登录态仍有效时静默续期（推荐挂定时任务）
 *   node _jxt_reauth_browser.js --keep-open        # 即使出错也不关浏览器（便于人工从页面抄 token）
 *   node _jxt_reauth_browser.js --self-test        # 自检：验证「浏览器 + CDP」链路可用（不碰京东）
 *   node _jxt_reauth_browser.js --timeout 300
 *
 * 退出码：0=成功换到 token 并写回  3=需要人工登录  4=未在页面上找到 token（已留档排错材料）
 *         5=环境受限（Chrome 默认目录禁 CDP / Chrome 占用 cookie 复制失败）—— 关掉 Chrome 重跑即可，无需扫码
 *         1=环境/异常
 *
 * ⚠️ 首次使用前须知：profile 目录 _jxt_profile_* 会保存京东登录态，属敏感数据，请勿提交/外传。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const PORT = 9333;
const AUTH_URL = 'https://oauth.jd.com/oauth/authorize?response_type=code&client_id=4D7B0643B2B9F421C7C3CA70AE2E1C9D&redirect_uri=https%3A%2F%2Fadssvc.jd.com%2FskillAuth%2F%23%2FskillAuth';
const JZT_URL = 'https://jzt.jd.com/';

const CMD_TIMEOUT = 12000;   // 单条 CDP 命令超时。必须短——跨站跳转会静默作废会话，长超时=白白干等
const PIN_TIMEOUT = 8000;    // 浏览器未就绪时，等 DevTools 端口的上限

const argv = process.argv.slice(2);
const UNATTENDED = argv.includes('--unattended');          // 无人值守：无头 + 失败不留窗口 + 写状态文件 + 校验 /api/jxt
const HEADLESS = argv.includes('--headless') || UNATTENDED;
const SELF_TEST = argv.includes('--self-test');
const KEEP_OPEN = argv.includes('--keep-open');
const ti = argv.indexOf('--timeout');
const WAIT_SEC = ti >= 0 ? (parseInt(argv[ti + 1], 10) || 120) : 120;
const bi = argv.indexOf('--browser');
const BROWSER_PREF = bi >= 0 ? String(argv[bi + 1] || 'auto').toLowerCase() : 'auto';
// 小熊POP（Chrome Profile 4）免动原 profile 的驱动方式：克隆「登录态最小集」到独立目录后带调试端口启动
const udArg = argv.indexOf('--user-data-dir');
const USER_DATA_DIR = udArg >= 0 ? String(argv[udArg + 1] || '') : '';
const pdArg = argv.indexOf('--profile-directory');
const PROFILE_DIRECTORY = pdArg >= 0 ? String(argv[pdArg + 1] || '') : '';
const cfArg = argv.indexOf('--clone-from');
const CLONE_FROM = cfArg >= 0 ? String(argv[cfArg + 1] || '') : '';
const VERIFY = argv.includes('--verify') || UNATTENDED;
const sjArg = argv.indexOf('--status-json');
const STATUS_JSON = sjArg >= 0 ? String(argv[sjArg + 1] || '') : path.join(__dirname, 'data', 'jxt_reauth_status.json');

// 浏览器候选：每条 [族, 路径]
const BROWSER_CANDIDATES = [
  ['edge', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'],
  ['edge', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'],
  ['chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe'],
  ['chrome', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'],
  ['chrome', path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'Application', 'chrome.exe').replace(/\\/g, '/')]
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * 选浏览器。按 --browser 偏好过滤，同族内取第一个存在的可执行文件。
 * 返回 { family, exe } 或 null。
 */
function findBrowser(pref) {
  const want = (pref && pref !== 'auto') ? pref : null;
  for (const [family, p] of BROWSER_CANDIDATES) {
    if (want && family !== want) continue;
    try { if (fs.existsSync(p)) return { family, exe: p }; } catch (e) {}
  }
  if (want) return findBrowser('auto');   // 指定族不存在 → 退回自动
  return null;
}

function profileDirFor(family) {
  return path.join(__dirname, '_jxt_profile_' + (family || 'edge'));
}

async function waitForDevtools(timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json/version');
      if (r.ok) return await r.json();
    } catch (e) { /* not ready */ }
    await sleep(300);
  }
  return null;
}

async function probeDevtools() {
  try {
    const r = await fetch('http://127.0.0.1:' + PORT + '/json/version');
    if (r.ok) return await r.json();
  } catch (e) {}
  return null;
}

async function listTargets() {
  try {
    const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
    if (r.ok) return await r.json();
  } catch (e) {}
  return [];
}

/** 极简 CDP 客户端：只用到 Runtime.evaluate / Page.navigate / Page.captureScreenshot / Browser.close */
function cdpConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params) {
        const mid = ++id;
        return new Promise((res, rej) => {
          pending.set(mid, { res, rej });
          try { ws.send(JSON.stringify({ id: mid, method: method, params: params || {} })); }
          catch (e) { pending.delete(mid); rej(e); return; }
          setTimeout(() => {
            if (pending.has(mid)) { pending.delete(mid); rej(new Error('CDP 超时: ' + method)); }
          }, CMD_TIMEOUT);
        });
      },
      close() { try { ws.close(); } catch (e) {} }
    }));
    ws.addEventListener('message', ev => {
      let m = null;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch (e) { return; }
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message || 'CDP 错误')); else p.res(m.result);
      }
    });
    ws.addEventListener('error', e => reject(new Error('CDP 连接失败: ' + ((e && e.message) || 'unknown'))));
  });
}

/**
 * 可自愈的 CDP 会话。
 * 🔴 关键修复（2026-09-24）：页面跨站跳转（oauth.jd.com → passport.jd.com）会换渲染进程，
 *    旧 WebSocket 静默作废 —— 命令不会报错，只会一直挂到超时。旧版因此干等 30s 后崩溃。
 *    现在：每次求值前重新拉取 target 列表，target 变了就重连；单条命令失败则重连重试（最多 3 次）。
 */
function makeSession() {
  let cdp = null, targetId = null;

  async function pin() {
    const list = await listTargets();
    const pages = list.filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pages.length) return false;
    // 优先接管 jd.com 域页面（SPA 可能开多个标签）
    const page = pages.find(t => /jd\.com/.test(t.url || '')) || pages[0];
    if (cdp && page.id === targetId) return true;
    if (cdp) { try { cdp.close(); } catch (e) {} cdp = null; }
    cdp = await cdpConnect(page.webSocketDebuggerUrl);
    targetId = page.id;
    try { await cdp.send('Runtime.enable', {}); } catch (e) {}
    try { await cdp.send('Page.enable', {}); } catch (e) {}
    return true;
  }

  async function ev(expr) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!await pin()) { await sleep(500); continue; }
      try {
        const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true });
        return (r && r.result && r.result.value) || '';
      } catch (e) {
        // 会话失效（跨站跳转常见） → 丢弃重连后重试
        try { cdp.close(); } catch (e2) {}
        cdp = null; targetId = null;
        await sleep(400);
      }
    }
    return '';
  }

  async function navigate(url) {
    if (!await pin()) return false;
    try { await cdp.send('Page.navigate', { url: url }); return true; }
    catch (e) { return false; }
  }

  async function screenshot() {
    if (!cdp) { if (!await pin()) return ''; }
    try {
      const s = await cdp.send('Page.captureScreenshot', { format: 'png' });
      return (s && s.data) || '';
    } catch (e) { return ''; }
  }

  function close() { try { if (cdp) cdp.close(); } catch (e) {} cdp = null; targetId = null; }

  return { ev, pin, navigate, screenshot, close };
}

/** 通过浏览器级 WebSocket 关掉整个浏览器（页面会话可能已失效，不能依赖它） */
async function closeBrowser() {
  try {
    const v = await probeDevtools();
    if (!v || !v.webSocketDebuggerUrl) return false;
    const b = await cdpConnect(v.webSocketDebuggerUrl);
    try { await b.send('Browser.close', {}); } catch (e) {}
    b.close();
    return true;
  } catch (e) { return false; }
}

function launchBrowser(exe, url, profileDir, headless, profileDirectory) {
  const args = [
    '--remote-debugging-port=' + PORT,
    '--remote-allow-origins=*',
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1280,900'
  ];
  if (profileDirectory) args.splice(3, 0, '--profile-directory=' + profileDirectory);
  if (headless) args.unshift('--headless=new');
  if (url) args.push(url);
  return spawn(exe, args, { stdio: 'ignore', detached: false });
}

/**
 * 克隆 Chrome 的「登录态最小集」到独立 user-data-dir（不触碰用户正在用的 profile）。
 * 只复制 Local State（含 DPAPI 包裹的 cookie 主密钥）+ 指定 profile 的 Preferences / Cookies，
 * 这样同一个 Windows 账号下 Chrome 能解出 jd.com 的登录 cookie，从而免登录直接跳授权结果页。
 */
function cloneChromeProfile(srcUserData, dstDir, profileDirName) {
  const rels = [
    'Local State',
    path.join(profileDirName, 'Preferences'),
    path.join(profileDirName, 'Secure Preferences'),
    path.join(profileDirName, 'Network', 'Cookies'),
    path.join(profileDirName, 'Network', 'Cookies-journal')
  ];
  let copied = 0;
  const failed = [];
  for (const rel of rels) {
    const from = path.join(srcUserData, rel);
    const to = path.join(dstDir, rel);
    try {
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      copied++;
    } catch (e) { failed.push(rel + '(' + (e.code || e.message) + ')'); }
  }
  return { copied: copied, failed: failed };
}

/** 续期状态台账：定时任务/看板都读它，失败时给出明确的 nextAction */
function writeStatus(patch) {
  try {
    fs.mkdirSync(path.dirname(STATUS_JSON), { recursive: true });
    let prev = {};
    try { prev = JSON.parse(fs.readFileSync(STATUS_JSON, 'utf8')); } catch (e) {}
    const rec = Object.assign({}, prev, { at: new Date().toISOString(), pid: process.pid, mode: UNATTENDED ? 'unattended' : 'manual' }, patch);
    fs.writeFileSync(STATUS_JSON, JSON.stringify(rec, null, 2), 'utf8');
  } catch (e) {
    try { console.error('⚠️ 写状态文件失败：' + e.message); } catch (e2) {}
  }
}

/** 写回 token 后校验 /api/jxt 是否已脱离 -6002 */
async function verifyJxtApi() {
  const base = process.env.JZT_BASE || 'http://127.0.0.1:8765';
  try {
    const r = await fetch(base + '/api/jxt', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '看下最近一天各营销场景的花费' })
    });
    const j = await r.json();
    return { http: r.status, code: j.code, success: j.success, ok: j.code !== -6002 && j.success !== false };
  } catch (e) { return { error: e.message, ok: false }; }
}

/**
 * 从页面文本里提取 session_token。
 * 实测形态：32 位十六进制 + 4 位小写后缀（例：1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6dxxxx，共 36 位）。
 * 谨慎起见收集全部候选，优先取「邻近出现 token/授权/会话/凭证 等字样」的那个。
 */
function extractToken(text) {
  const re = /\b[0-9a-f]{32}[a-z0-9]{4}\b/g;
  const seen = new Set(), hits = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const t = m[0];
    if (seen.has(t)) continue;
    seen.add(t);
    hits.push({ token: t, near: text.slice(Math.max(0, m.index - 120), m.index + 120) });
  }
  const ranked = hits
    .map(h => Object.assign({}, h, { score: /token|授权|会话|凭证|session/i.test(h.near) ? 2 : 1 }))
    .sort((a, b) => b.score - a.score);
  return { token: ranked.length ? ranked[0].token : '', candidates: ranked.map(h => h.token) };
}

function isLoginUrl(u) {
  return /passport\.jd\.com|\/login|qr|scan|sso/i.test(String(u || ''));
}

/** 收尾：按需保留或关闭浏览器，并给出可照抄的下一步 */
async function finish(code, child, opts) {
  const keep = (KEEP_OPEN || (opts && opts.keepOnFail)) && !UNATTENDED;
  if (!keep) {
    await closeBrowser();
    try { if (child) child.kill(); } catch (e) {}
  } else {
    console.log('\nℹ️ 浏览器保持打开（--keep-open / 失败保留），你可直接从页面复制 token。');
  }
  process.exitCode = code;
}

// ---------------- 自检：只验证 浏览器 + CDP 链路，不碰京东 ----------------
async function selfTest() {
  const br = findBrowser(BROWSER_PREF);
  if (!br) { console.error('❌ 未找到 Edge/Chrome 可执行文件'); process.exitCode = 1; return; }
  console.log('浏览器：' + br.exe + '（' + br.family + '）');
  const tmpProfile = path.join(os.tmpdir(), '_jxt_selftest_' + br.family);
  const child = launchBrowser(br.exe, 'about:blank', tmpProfile, true);
  const ver = await waitForDevtools(30000);
  if (!ver) { console.error('❌ DevTools 端口未就绪'); try { child.kill(); } catch (e) {} process.exitCode = 1; return; }
  console.log('DevTools：' + (ver.Browser || ver.webSocketDebuggerUrl || 'ok'));
  const s = makeSession();
  const v = parseInt(await s.ev('2+2'), 10);
  console.log('CDP Runtime.evaluate → 2+2 = ' + v);
  // 再验一次「重连自愈」：强制丢会话后再求值，应仍能拿到结果
  s.close();
  const v2 = parseInt(await s.ev('6*7'), 10);
  console.log('CDP 断线重连后求值 → 6*7 = ' + v2 + (v2 === 42 ? '（自愈正常）' : '（⚠️ 自愈异常）'));
  s.close();
  await closeBrowser();
  try { child.kill(); } catch (e) {}
  if (v === 4 && v2 === 42) { console.log('\n✅ 自检通过：浏览器 + CDP 链路可用且能自愈，可以跑真实重授权。'); process.exitCode = 0; }
  else { console.error('\n❌ 自检失败：CDP 求值结果异常'); process.exitCode = 1; }
}

// ---------------- 真实重授权 ----------------
async function reauth() {
  const br = findBrowser(BROWSER_PREF);
  if (!br) { console.error('❌ 未找到 Edge/Chrome，无法自动续期（请仍用 node _jxt_auth.js 手工写入）'); process.exitCode = 1; return; }

  let profileDir = USER_DATA_DIR || profileDirFor(br.family);
  const profileDirectory = PROFILE_DIRECTORY || '';
  // 登录态 cookie 复制失败（Chrome 正在运行 → EBUSY）时，走到登录页并不代表 SSO 真的过期，
  // 只是这次没带登录态进去。记下来，失败时给出「先关 Chrome」而不是「去扫码」。
  let cookiesLocked = false;
  console.log('=== 京小通自动续期（CDP 直连 ' + (HEADLESS ? '无头' : '有头') + ' 模式）===');
  console.log('浏览器  ：' + br.exe + '（' + br.family + '）');

  // Chrome 136+ 硬限制：默认用户目录禁止远程调试 → 给出可执行处置，而不是静默失败
  const isDefaultChromeDir = /Google[\\/]Chrome[\\/]User Data[\\/]?$/i.test(profileDir);
  if (br.family === 'chrome' && isDefaultChromeDir && !CLONE_FROM) {
    const msg = 'Chrome 136+ 禁止对默认用户目录开 --remote-debugging-port。处置：加 --clone-from "<Chrome User Data>" --profile-directory "Profile 4"（克隆登录态到独立目录，不动你正在用的浏览器）；或在不使用的浏览器上跑一次 --user-data-dir 独立目录。';
    console.error('\n❌ ' + msg);
    writeStatus({ result: 'cdp_blocked', needAction: 'clone_or_dedicated_profile', message: msg, exitCode: 5 });
    process.exitCode = 5;
    return;
  }

  if (CLONE_FROM) {
    if (!profileDirectory) {
      console.error('❌ --clone-from 需要同时给 --profile-directory（小熊POP = "Profile 4"）');
      writeStatus({ result: 'bad_args', needAction: 'add_profile_directory', message: '缺少 --profile-directory', exitCode: 5 });
      process.exitCode = 5;
      return;
    }
    if (!USER_DATA_DIR) profileDir = path.join(__dirname, '_jxt_profile_pop');
    fs.mkdirSync(profileDir, { recursive: true });
    const cp = cloneChromeProfile(CLONE_FROM, profileDir, profileDirectory);
    console.log('Profile ：' + profileDir + ' ← 克隆自 ' + CLONE_FROM + '\\' + profileDirectory + '（登录态最小集 ' + cp.copied + ' 个文件）');
    const locked = cp.failed.filter(f => /EBUSY|EPERM|EACCES/.test(f));
    cookiesLocked = locked.some(f => /Cookies/.test(f));
    if (cp.failed.length) {
      console.log('  ⚠️ 复制失败：' + cp.failed.join('、'));
      if (cookiesLocked) console.log('     → Chrome 正在运行占用 cookie 文件。本次只能用上次克隆的登录态；若下面走到登录页，请先完全退出 Chrome 再重跑。');
    }
    writeStatus({ result: 'profile_cloned', cloneFrom: CLONE_FROM, profileDirectory: profileDirectory, copied: cp.copied, copyFailed: cp.failed });
  } else {
    fs.mkdirSync(profileDir, { recursive: true });
    console.log('Profile ：' + profileDir + '（保存京东登录态，属敏感数据）');
  }
  console.log('等待上限：' + WAIT_SEC + ' 秒');

  // 端口已被占用 → 复用已开的调试浏览器，避免第二实例锁 profile
  let child = null;
  let ver = await probeDevtools();
  if (ver) {
    console.log('ℹ️ 检测到已有调试浏览器在 ' + PORT + ' 端口，直接复用（不新开窗口）。');
  } else {
    child = launchBrowser(br.exe, AUTH_URL, profileDir, HEADLESS, profileDirectory);
    ver = await waitForDevtools(30000);
  }
  if (!ver) {
    console.error('❌ DevTools 端口未就绪；若已有同 profile 的浏览器在跑，请先全部关闭再重试');
    try { if (child) child.kill(); } catch (e) {}
    process.exitCode = 1; return;
  }

  const s = makeSession();
  if (!await s.pin()) {
    console.error('❌ 未找到可调试页面');
    await finish(1, child);
    return;
  }
  console.log('已接管调试会话，页面：' + (await s.ev('location.href')).slice(0, 120));

  // 阶段 1：等登录态（无头模式下若未登录只能报错让用户改用有头）
  let loggedIn = false;
  let sawLoginPage = false;
  const t0 = Date.now();
  let lastBeat = 0;
  while ((Date.now() - t0) < WAIT_SEC * 1000) {
    const url = await s.ev('location.href');
    const text = await s.ev('document.body ? document.body.innerText : ""');
    if (!url) {
      // 求值全失败：可能页面正在跳转，等一拍再来
      await sleep(1500);
      continue;
    }
    if (isLoginUrl(url)) {
      sawLoginPage = true;
      // cookie 没复制成功时，落登录页是必然结果 —— 不必再干等 WAIT_SEC，直接判 need_close_chrome
      if (cookiesLocked) break;
      const el = Math.round((Date.now() - t0) / 1000);
      if (el - lastBeat >= 15) { lastBeat = el; console.log('  ⏳ 已在登录页，等待人工登录… ' + el + 's / ' + WAIT_SEC + 's'); }
      await sleep(2000);
      continue;
    }
    // 登录态判据：已在 jd.com 域且页面没有明显的登录/扫码字样
    if (/jd\.com/.test(url) && !/扫码|登录|请先登录|二维码/.test(text.slice(0, 400))) { loggedIn = true; break; }
    await sleep(2000);
  }

  if (!loggedIn) {
    if (cookiesLocked) {
      console.error('\n❌ 无法自动续期：Chrome 正在运行，登录态 cookie 被占用（EBUSY），本次克隆没带上登录态。');
      console.error('   → 处置（无需扫码）：完全退出 Chrome（任务栏和托盘都退掉）后重跑：');
      console.error('     node _jxt_reauth_browser.js --unattended --clone-from "%LOCALAPPDATA%\\Google\\Chrome\\User Data" --profile-directory "Profile 4"');
      console.error('   → 或者：把下面的「定时任务」改成先关 Chrome 再续期，续期完再让用户自己开。');
      writeStatus({ result: 'need_close_chrome', needCloseChrome: true, exitCode: 5, profileDir: profileDir,
        message: 'Chrome 正在运行，登录态 cookie 无法复制（EBUSY）；关掉 Chrome 后重跑即可自动续期',
        nextAction: 'close_chrome_then_rerun' });
      await finish(5, child, { keepOnFail: true });
      return;
    }
    if (HEADLESS) {
      console.error('\n❌ 需要人工登录：profile 里的京东 SSO 已过期（无头模式无法扫码）。');
      console.error('   → 处置：有头跑一次 node _jxt_reauth_browser.js' + (br.family === 'chrome' ? ' --browser chrome' : '') + (CLONE_FROM ? ' --clone-from "<Chrome User Data>" --profile-directory "' + profileDirectory + '"' : '') + '，在弹出的窗口里扫码登录；之后 profile 会记住登录态。');
    } else {
      console.error('\n❌ 需要人工登录：' + WAIT_SEC + ' 秒内未检测到登录态。');
      console.error('   → 处置：在弹出的浏览器窗口里完成京准通扫码/账号登录后重新运行本脚本。');
    }
    if (sawLoginPage) console.error('   （检测到登录页跳转，说明确实需要人工登录一次）');
    writeStatus({ result: 'need_manual_login', needManualLogin: true, exitCode: 3, profileDir: profileDir,
      message: '京东 SSO 已过期，需要人工扫码登录一次', nextAction: 'headed_run_then_login' });
    await finish(3, child, { keepOnFail: true });
    return;
  }
  console.log('✅ 登录态有效，进入授权页取 token…');

  // 阶段 2：先在当前页找 token；找不到再跳授权链接（避免无谓地重走一次 OAuth）
  let found = extractToken(await s.ev('document.body ? document.body.innerText : ""'));
  if (!found.token) {
    const cur = await s.ev('location.href');
    if (!/oauth\.jd\.com\/oauth\/authorize/.test(cur)) {
      console.log('  → 当前不在授权页，跳转 ' + AUTH_URL.slice(0, 60) + '…');
      await s.navigate(AUTH_URL);
    }
  }

  let lastText = '';
  let lastUrl = '';
  const t1 = Date.now();
  let beat = 0;
  while (!found.token && (Date.now() - t1) < 60000) {
    lastUrl = await s.ev('location.href');
    lastText = await s.ev('document.body ? document.body.innerText : ""');
    found = extractToken(lastText);
    if (found.token) break;
    const el = Math.round((Date.now() - t1) / 1000);
    if (el - beat >= 10) { beat = el; console.log('  ⏳ 等待授权结果页… ' + el + 's / 60s | url=' + String(lastUrl).slice(0, 80)); }
    if (/passport\.jd\.com/.test(lastUrl)) { sawLoginPage = true; break; }
    await sleep(2000);
  }

  if (!found.token) {
    // 留档排错材料
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const dumpFile = path.join(__dirname, '_jxt_reauth_dump_' + ts + '.txt');
    let shot = '';
    try {
      const data = await s.screenshot();
      if (data) {
        shot = path.join(__dirname, '_jxt_reauth_dump_' + ts + '.png');
        fs.writeFileSync(shot, Buffer.from(data, 'base64'));
      }
    } catch (e) {}
    fs.writeFileSync(dumpFile, 'URL: ' + lastUrl + '\n\n' + lastText, 'utf8');
    console.error('\n❌ 未能在页面上提取到 session_token。');
    console.error('   已留档：' + path.basename(dumpFile) + (shot ? ' / ' + path.basename(shot) : ''));
    console.error('   页面文本长度 ' + lastText.length + '，前 300 字：' + lastText.replace(/\s+/g, ' ').slice(0, 300));
    console.error('\n   → 浏览器已保留打开：可直接从页面复制 session_token，再执行 node _jxt_auth.js <session_token>；');
    console.error('   → 或用 --keep-open 重跑并把 dump 文件内容发我，我按实际页面结构改提取规则。');
    if (sawLoginPage) console.error('   → 注意：过程中出现了登录页跳转，可能是登录态刚好失效。');
    writeStatus({ result: sawLoginPage ? 'need_manual_login' : 'token_not_found',
      needManualLogin: !!sawLoginPage, exitCode: sawLoginPage ? 3 : 4,
      url: lastUrl, dump: path.basename(dumpFile), screenshot: shot ? path.basename(shot) : '',
      pageTextLen: lastText.length, message: sawLoginPage ? '登录页拦截，需要人工登录' : '授权页未出现 token' });
    await finish(4, child, { keepOnFail: true });
    return;
  }

  if (found.candidates.length > 1) {
    console.log('ℹ️ 页面出现 ' + found.candidates.length + ' 个候选串，已按「邻近 token/授权字样」择优：');
    found.candidates.forEach((c, i) => console.log('   ' + (i + 1) + '. …' + c.slice(-6) + (c === found.token ? '  ← 采用' : '')));
  }
  console.log('✅ 提取到 session_token：…' + found.token.slice(-6) + '（' + found.token.length + ' 位）');
  console.log('→ 调用 _jxt_auth.js 校验并写回…\n');
  writeStatus({ result: 'token_found', tokenTail: found.token.slice(-6), url: lastUrl });

  await finish(0, child);
  s.close();

  const r = spawnSync(process.execPath, [path.join(__dirname, '_jxt_auth.js'), found.token], { stdio: 'inherit', timeout: 180000 });
  const wrote = r.status === 0;
  let verify = null;
  if (wrote && VERIFY) {
    console.log('\n⏳ 校验 /api/jxt（是否已脱离 -6002）…');
    verify = await verifyJxtApi();
    console.log(verify.ok ? '✅ /api/jxt 可用（code=' + verify.code + '）' : '❌ /api/jxt 仍不可用：' + JSON.stringify(verify));
  }
  writeStatus({
    result: !wrote ? 'auth_write_failed' : (verify && verify.ok === false ? 'verify_failed' : 'ok'),
    exitCode: wrote && (!verify || verify.ok !== false) ? 0 : 1,
    tokenTail: found.token.slice(-6), verify: verify
  });
  process.exitCode = wrote && (!verify || verify.ok !== false) ? 0 : 1;
}

(async () => {
  if (SELF_TEST) return selfTest();
  return reauth();
})().catch(e => {
  console.error('❌ 异常：' + ((e && e.stack) || e));
  process.exitCode = 1;
});
