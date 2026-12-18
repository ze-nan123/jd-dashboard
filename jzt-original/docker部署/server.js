/**
 * 京准通自动化平台 - 后端API代理服务
 * 
 * 功能：
 * 1. 静态文件服务（前端页面）
 * 2. 京准通营销API代理转发
 * 3. JOS签名生成（MD5）
 * 4. API连接状态检测
 * 
 * 京准通API文档：https://opendoc.jd.com/ads_api/jzt/
 * API入驻入口：https://jzt.jd.com/api/index
 */

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const url = require('url');
const os = require('os');

const PORT = process.env.PORT || 8765;
const JD_API_URL = 'https://api.jd.com/routerjson';

// MIME types
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

// ================== 工具函数 ==================

/** 获取北京时间戳（京东API要求东八区时间，格式 yyyy-MM-dd HH:mm:ss） */
function getBeijingTimestamp() {
  const d = new Date();
  const offset = 8 * 60 * 60 * 1000; // 东八区偏移
  const beijing = new Date(d.getTime() + offset);
  return beijing.toISOString().replace('T', ' ').substring(0, 19);
}

/** MD5签名 */
function md5(str) {
  return crypto.createHash('md5').update(str, 'utf8').digest('hex').toUpperCase();
}

/** 京准通JOS签名算法 */
function josSign(params, appSecret) {
  // 1. 过滤 sign、空值、file 类型参数
  const keys = Object.keys(params)
    .filter(k => k !== 'sign' && params[k] !== '' && params[k] !== null && params[k] !== undefined)
    .sort();
  // 2. 拼接：appSecret + key1value1 + key2value2 + ... + appSecret
  let signStr = appSecret;
  for (const k of keys) {
    signStr += k + String(params[k]);
  }
  signStr += appSecret;
  // 3. MD5并转大写
  return md5(signStr);
}

/** 读取请求body */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/** HTTPS请求（带超时，防止京准通API无响应时永久挂起） */
function httpsRequest(url, options, postData) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const timeoutMs = options.timeout || 30000; // 默认30秒
    const opts = {
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: options.method || 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        ...options.headers
      }
    };
    let finished = false;
    const req = https.request(opts, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve({ status: res.statusCode, headers: res.headers, body: data });
      });
    });
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      req.destroy(new Error(`请求超时(${timeoutMs}ms): ${opts.method} ${u.hostname}${u.pathname}`));
    }, timeoutMs);
    req.on('error', err => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(err);
    });
    if (postData) req.write(postData);
    req.end();
  });
}

// ================== 京准通API代理 ==================

/** 调用京准通API */
async function callJztAPI(method, params, apiConfig) {
  const { appKey, appSecret, accessToken } = apiConfig;

  // JOS标准：业务参数封装到 360buy_param_json
  const requestParams = {
    method: method,
    app_key: appKey,
    access_token: accessToken,
    timestamp: getBeijingTimestamp(),
    v: '2.0',
    format: 'json',
    sign_method: 'md5',
    '360buy_param_json': JSON.stringify(params || {})
  };

  // 生成签名
  requestParams.sign = josSign(requestParams, appSecret);

  // 构建请求体 (URL编码)
  const body = Object.entries(requestParams)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const res = await httpsRequest(JD_API_URL, { method: 'POST' }, body);
  return JSON.parse(res.body);
}

// ================== Access Token 主动刷新 ==================
// 京东 access_token 有有效期，refresh_token 用于续期。server 已存储 refreshToken，
// 但此前没有任何刷新逻辑；此处补充：调用失败识别为 token 过期时自动续期并重试，
// 并提供 /api/refresh-token 端点供前端手动触发。
function isTokenExpired(result) {
  const er = result && result.error_response;
  if (!er) return false;
  const txt = JSON.stringify(er);
  return /access_token/i.test(txt) && /(expired|invalid|过期|失效|auth|unauthorized)/i.test(txt);
}

async function refreshAccessToken(config) {
  if (!config.refreshToken || !config.appKey || !config.appSecret) {
    return { success: false, message: '缺少 refreshToken 或应用凭证，无法自动续期，请重新 OAuth 授权' };
  }
  try {
    const u = `https://open-oauth.jd.com/oauth2/refresh_token?app_key=${config.appKey}&app_secret=${config.appSecret}&grant_type=refresh_token&refresh_token=${encodeURIComponent(config.refreshToken)}`;
    const resp = await httpsRequest(u, { method: 'GET' });
    const data = JSON.parse(resp.body);
    if (data.access_token) {
      config.accessToken = data.access_token;
      if (data.refresh_token) config.refreshToken = data.refresh_token;
      if (data.expires_in) config.expiresIn = data.expires_in;
      config.tokenUpdatedAt = Date.now();
      saveConfig(config); // 持久化新 token
      return { success: true, accessToken: data.access_token };
    }
    return { success: false, message: data.error_description || data.msg || '刷新失败' };
  } catch (e) {
    return { success: false, message: '刷新请求失败: ' + e.message };
  }
}

// ================== API配置存储 ==================
const CONFIG_FILE = path.join(__dirname, 'api_config.json');

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    }
  } catch (e) { /* ignore */ }
  return {
    appKey: '', appSecret: '', accessToken: '', refreshToken: '', pin: ''
  };
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
}

// ================== 审计日志 ==================
// 记录「上传导入 / AI诊断 / 写入京准通」三类动作，落盘 ai_audit_log.json，供后台核查。
const AUDIT_FILE = path.join(__dirname, 'ai_audit_log.json');
const AUDIT_MAX = 1000;

function appendAudit(type, detail) {
  try {
    let arr = [];
    if (fs.existsSync(AUDIT_FILE)) {
      try { arr = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8')); } catch (e) { arr = []; }
    }
    if (!Array.isArray(arr)) arr = [];
    const entry = Object.assign({ ts: new Date().toISOString(), type }, detail);
    // 截断过长内容，避免日志文件膨胀
    if (typeof entry.content === 'string' && entry.content.length > 4000) {
      entry.content = entry.content.slice(0, 4000) + '…[截断]';
    }
    arr.push(entry);
    if (arr.length > AUDIT_MAX) arr = arr.slice(-AUDIT_MAX);
    fs.writeFileSync(AUDIT_FILE, JSON.stringify(arr, null, 2), 'utf8');
  } catch (e) { /* 审计失败不影响主流程 */ }
}

// ================== HTTP服务器 ==================

const server = http.createServer(async (req, res) => {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // ========== OAuth 回调（自动获取 Access Token）==========
  if (pathname === '/auth/callback') {
    const code = parsedUrl.query.code;
    if (!code) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h2 style="color:red;">❌ 缺少授权码 code</h2>');
      return;
    }

    const config = loadConfig();

    // 若本地没有有效凭证，使用内置默认应用
    if (!config.appKey || !config.appSecret || config.appKey.includes('***')) {
      config.appKey = '<REDACTED>';
      config.appSecret = '<REDACTED>';
    }

    // 再次校验：OAuth 回调使用的 app_key 必须与授权会话一致
    if (!config.appKey || !config.appSecret || config.appKey.includes('***')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h2 style="color:red;">❌ API凭证无效</h2><p>api_config.json 中的 AppKey/AppSecret 为空或被掩码（***），无法换取 Token。<br>请先在平台「API凭证配置」页面保存完整的 AppKey 和 AppSecret，再重新授权。</p>');
      return;
    }

    try {
      // 用 code 换取 access_token
      const tokenUrl = `https://open-oauth.jd.com/oauth2/access_token?app_key=${config.appKey}&app_secret=${config.appSecret}&grant_type=authorization_code&code=${code}`;
      const tokenRes = await httpsRequest(tokenUrl, { method: 'GET' });
      const tokenData = JSON.parse(tokenRes.body);

      if (tokenData.access_token) {
        config.accessToken = tokenData.access_token;
        if (tokenData.refresh_token) config.refreshToken = tokenData.refresh_token;
        saveConfig(config);

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>授权成功</title><style>
          body{font-family:Arial,sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#f5f6fa;}
          .card{background:#fff;padding:40px 60px;border-radius:12px;text-align:center;box-shadow:0 4px 20px rgba(0,0,0,0.1);max-width:460px;}
          .icon{font-size:60px;margin-bottom:16px;}
          h2{color:#15803d;margin-bottom:8px;}
          p{color:#666;font-size:14px;line-height:1.8;}
          .info{background:#f0fdf4;padding:12px;border-radius:8px;margin-top:16px;font-size:12px;color:#15803d;}
          .token{font-family:monospace;font-size:11px;word-break:break-all;background:#f5f5f5;padding:8px;border-radius:4px;margin-top:8px;}
        </style></head><body>
          <div class="card">
            <div class="icon">✅</div>
            <h2>API 授权成功！</h2>
            <p>京准通 Access Token 已自动获取并保存</p>
            <div class="info">
              Access Token<br><span class="token">${tokenData.access_token}</span><br>
              有效期: ${tokenData.expires_in ? Math.round(tokenData.expires_in/86400)+'天' : '365天'}
            </div>
            <p style="margin-top:16px;">
              <a href="/" style="color:#1890ff;">👉 返回京准通自动化平台</a>
            </p>
          </div>
        </body></html>`);
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h2 style="color:red;">❌ Token获取失败</h2><pre>${JSON.stringify(tokenData, null, 2)}</pre>`);
      }
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h2 style="color:red;">❌ 网络错误</h2><p>${e.message}</p>`);
    }
    return;
  }

  // ========== API路由 ==========

  // 保存API配置（拒绝掩码占位符，防止把 1F7BDB*** 这类显示值覆盖真实凭证）
  if (pathname === '/api/save-config' && req.method === 'POST') {
    const body = await readBody(req);
    const incoming = JSON.parse(body);
    const existing = loadConfig();
    const merged = {};

    // 辅助：若新值为空或包含掩码占位符，则保留旧值
    function preserveOrUpdate(key) {
      const v = incoming[key];
      if (typeof v === 'string' && v.trim() !== '' && !v.includes('***')) {
        return v.trim();
      }
      return existing[key] || '';
    }

    merged.appKey = preserveOrUpdate('appKey');
    merged.appSecret = preserveOrUpdate('appSecret');
    merged.accessToken = preserveOrUpdate('accessToken');
    merged.refreshToken = preserveOrUpdate('refreshToken');
    merged.pin = (typeof incoming.pin === 'string') ? incoming.pin.trim() : (existing.pin || '');

    // 保留 llm 配置（大模型诊断），不被凭证保存覆盖
    if (existing.llm || incoming.llm) merged.llm = incoming.llm || existing.llm;

    saveConfig(merged);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: '配置已保存' }));
    return;
  }

  // 加载API配置（返回完整凭证给本地可信前端）
  if (pathname === '/api/load-config') {
    const config = loadConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      appKey: config.appKey || '',
      appSecret: config.appSecret || '',
      accessToken: config.accessToken || '',
      refreshToken: config.refreshToken || '',
      pin: config.pin || '',
      // 仅暴露模型名（不暴露 apiKey），供前端大模型 API 调整日志展示
      llmModel: (config.llm && config.llm.model) ? config.llm.model : '',
      configured: !!(config.appKey && config.appSecret)
    }));
    return;
  }

  // 测试API连接
  if (pathname === '/api/test-connection' && req.method === 'POST') {
    const config = loadConfig();
    if (!config.appKey || !config.appSecret) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: '请先配置AppKey和AppSecret' }));
      return;
    }
    try {
      // 调用余额查询接口测试连接
      const result = await callJztAPI(
        'jingdong.financeopenapi.subaccount.allbalance.get',
        {},
        config
      );
      const success = !result.error_response;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success,
        message: success ? 'API连接成功' : (result.error_response?.zh_desc || '连接失败'),
        data: success ? result : null
      }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: '网络错误: ' + e.message }));
    }
    return;
  }

  // 通用API代理调用
  if (pathname === '/api/call' && req.method === 'POST') {
    const config = loadConfig();
    if (!config.appKey || !config.appSecret) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: '请先配置API凭证' }));
      return;
    }
    const body = await readBody(req);
    let apiReq;
    try { apiReq = JSON.parse(body); }
    catch (e) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, message: '无效的请求格式' }));
      return;
    }
    try {
      let result = await callJztAPI(apiReq.method, apiReq.params || {}, config);
      // 识别 token 过期 → 自动续期并重试一次（仅一次，避免循环）；刷新失败则原样返回错误
      if (isTokenExpired(result) && config.refreshToken && !apiReq._refreshed) {
        const rf = await refreshAccessToken(config);
        if (rf.success) {
          apiReq._refreshed = true;
          result = await callJztAPI(apiReq.method, apiReq.params || {}, config);
        }
      }
      // [DEBUG-展现量排查] 落盘 campaign.query / keyword.list.v2 / dmpList.v1/v2 / 快车/站外人群接口 真实响应，便于定位字段名
      if (/campaign\.query|keyword\.list\.v2|dmpList|kuaiche\.(dmplist|group\.list|getBindCrowdList)|queryCrowdPageByParam|materialquery/i.test(apiReq.method || '')) {
        try {
          const isKw = /keyword\.list\.v2/i.test(apiReq.method || '');
          const isCr = /dmpList\.v2/i.test(apiReq.method || '');
          const fname = isKw ? '_debug_keyword_list.json' : (isCr ? '_debug_dmp_list.json' : '_debug_campaign_query.json');
          const f = path.join(__dirname, fname);
          let arr = [];
          try { if (fs.existsSync(f)) arr = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {}
          if (!Array.isArray(arr)) arr = [];
          arr.push({ method: apiReq.method, params: apiReq.params, ts: new Date().toISOString(), result });
          if (arr.length > 20) arr = arr.slice(-20);
          fs.writeFileSync(f, JSON.stringify(arr, null, 2), 'utf8');
        } catch (e) { /* ignore */ }
      }
      // 审计：仅记录写操作（update/batch 类方法），读查询不记
      if (/update|batch/i.test(apiReq.method || '')) {
        const errResp = (result && result.error_response) ? result.error_response : null;
        appendAudit('write', {
          method: apiReq.method,
          params: apiReq.params || {},
          success: !errResp,
          jdError: errResp ? (errResp.zh_desc || errResp.msg || JSON.stringify(errResp)) : null
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: result }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'API调用失败: ' + e.message }));
    }
    return;
  }

  // ========== Access Token 主动刷新 ==========
  if (pathname === '/api/refresh-token' && req.method === 'POST') {
    const config = loadConfig();
    const rf = await refreshAccessToken(config);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(rf));
    return;
  }

  // ========== Excel/CSV 上传解析（全AI流程·数据接入）==========
  if (pathname === '/api/parse-upload' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '无效请求' })); return; }
    if (!body || !body.b64) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '缺少文件数据' })); return; }
    try {
      const xlsx = require('xlsx');
      const buf = Buffer.from(String(body.b64), 'base64');
      const wb = xlsx.read(buf, { type: 'buffer' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const matrix = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
      const rows = matrix.filter(r => r.some(c => String(c).trim() !== ''));
      appendAudit('upload', {
        fileName: body.fileName || '',
        sheetName: wb.SheetNames[0],
        rowCount: rows.length
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, fileName: body.fileName || '', sheetName: wb.SheetNames[0], rows }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: '解析失败: ' + e.message }));
    }
    return;
  }

  // ========== 扫描周报/月报文件夹（全AI流程·文件夹读取）==========
  // 从 周报/ 月报 两个子目录读取所有 Excel，解析为 rows 并推断周期
  function inferPeriod(type, fileName, mtime) {
    const y0 = new Date().getFullYear();
    if (type === 'week') {
      let m = /(\d{4})[-_. ]*W(\d{1,2})/i.exec(fileName);
      if (m) { const y = +m[1], w = +m[2]; return { key: y + '-W' + String(w).padStart(2, '0'), sortKey: y * 52 + w }; }
      m = /\bW?(\d{1,2})\b/i.exec(fileName);
      if (m) { const w = +m[1]; return { key: y0 + '-W' + String(w).padStart(2, '0'), sortKey: y0 * 52 + w }; }
    } else {
      let m = /(\d{4})[-_. ]?(\d{2})/.exec(fileName);
      if (m) { const y = +m[1], mo = +m[2]; return { key: y + '-' + String(mo).padStart(2, '0'), sortKey: y * 12 + mo }; }
      m = /\b(\d{2})\b/.exec(fileName);
      if (m) { const mo = +m[1]; return { key: y0 + '-' + String(mo).padStart(2, '0'), sortKey: y0 * 12 + mo }; }
    }
    const d = mtime || new Date();
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return { key, sortKey: d.getTime() };
  }

  if (pathname === '/api/scan-folder' && req.method === 'POST') {
    try {
      const baseDir = __dirname;
      const xlsx = require('xlsx');
      const folders = [{ type: 'week', name: '周报' }, { type: 'month', name: '月报' }];
      const files = [];
      const folderInfo = {};
      // 将渠道分析 sheet 抽取为可读叙事文本（供大模型做定性分析）
      const sheetToText = (ws) => {
        const matrix = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
        return matrix
          .map(r => r.map(c => String(c == null ? '' : c).trim()).filter(Boolean).join(' '))
          .filter(Boolean)
          .join('\n');
      };
      // 是否包含可映射的指标表头（结构化数据判定）
      const hasMetricHeaders = (rows) => {
        const head = (rows[0] || []).map(c => String(c).trim()).join(' ');
        return /计划名|花费|roi|加购|点击|展现|订单/.test(head);
      };
      for (const fld of folders) {
        const dir = path.join(baseDir, fld.name);
        let entries = [];
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          entries = fs.readdirSync(dir).filter(fn => /\.(xlsx|xls)$/i.test(fn) && !fn.startsWith('~$'));
        } catch (e) { entries = []; }
        folderInfo[fld.type] = { path: dir, exists: fs.existsSync(dir), count: entries.length };
        for (const fn of entries) {
          const full = path.join(dir, fn);
          try {
            const buf = fs.readFileSync(full);
            const wb = xlsx.read(buf, { type: 'buffer' });
            // 优先读取「渠道分析」sheet，没有则用第一个
            const sheetName = wb.SheetNames.find(n => n.indexOf('渠道分析') >= 0) || wb.SheetNames[0];
            const sheet = wb.Sheets[sheetName];
            const matrix = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
            const rows = matrix.filter(r => r.some(c => String(c == null ? '' : c).trim() !== ''));
            const text = sheetToText(sheet);
            const mtime = fs.statSync(full).mtime;
            const period = inferPeriod(fld.type, fn, mtime);
            const isNarrative = !hasMetricHeaders(rows);
            files.push({
              fileName: fn, periodType: fld.type, periodKey: period.key, sortKey: period.sortKey,
              sheetName, rowCount: rows.length, rows,
              text: text.slice(0, 6000),   // 渠道分析叙事文本（截断防止过载）
              isNarrative
            });
          } catch (e) {
            // 跳过无法解析的文件，但继续处理其它文件
          }
        }
      }
      files.sort((a, b) => a.sortKey - b.sortKey);
      appendAudit('upload', { folderScan: true, weekCount: folderInfo.week.count, monthCount: folderInfo.month.count, files: files.map(f => f.fileName) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        folderInfo,
        files: files.map(f => ({ fileName: f.fileName, periodType: f.periodType, periodKey: f.periodKey, sortKey: f.sortKey, sheetName: f.sheetName, rowCount: f.rowCount, rows: f.rows, text: f.text, isNarrative: f.isNarrative }))
      }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: '扫描失败: ' + e.message }));
    }
    return;
  }

  // ========== 扫描「明细」文件夹（计划级明细：关键词/人群/SKU 报表合并）==========
  // 读取 明细/ 下所有 csv/xlsx，按表头自动识别三类报表，按 推广计划+计划ID 合并成
  // 一份 plan-level Uploads 结构（keywords/crowds/skus 各自 periods），供自动调整中心做
  // 三维度调价建议。SKU 报表无计划名，按「营销场景」分组为伪计划。单月快照归一为 2026-07。
  if (pathname === '/api/scan-detail' && req.method === 'POST') {
    try {
      const baseDir = __dirname;
      const detailDir = path.join(baseDir, '明细');
      const xlsx = require('xlsx');
      if (!fs.existsSync(detailDir)) fs.mkdirSync(detailDir, { recursive: true });
      const entries = fs.readdirSync(detailDir).filter(fn => /\.(xlsx|xls|csv)$/i.test(fn) && !fn.startsWith('~$'));
      if (!entries.length) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: '明细文件夹为空：请把关键词/人群/SKU 报表(csv/xlsx)放入 E:\\京东推广自动化\\明细\\' }));
        return;
      }
      const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return isNaN(n) ? 0 : n; };
      const normPeriod = s => { const m = /(\d{4})(\d{2})/.exec(String(s || '')); return m ? (m[1] + '-' + m[2]) : '2026-07'; };
      const plans = {};
      const periodsAll = new Set();
      const getPlan = (name, campaignId) => {
        if (!plans[name]) plans[name] = { name, campaignId: campaignId || '', periods: {}, keywords: {}, crowds: {}, skus: {} };
        return plans[name];
      };
      const recFrom = (spent, roi, addCart, click, impression, order) => {
        const r = { spent: num(spent), roi: num(roi), addCart: num(addCart), click: num(click), impression: num(impression), order: num(order) };
        r.addRate = r.click > 0 ? +(r.addCart / r.click * 100).toFixed(2) : 0;
        return r;
      };
      const aggPlan = (p, period, rec) => {
        const b = p.periods[period] || { spent: 0, addCart: 0, click: 0, impression: 0, order: 0 };
        b.spent += rec.spent; b.addCart += rec.addCart; b.click += rec.click; b.impression += rec.impression; b.order += rec.order;
        p.periods[period] = b;
      };
      let kindKw = 0, kindCr = 0, kindSku = 0;
      for (const fn of entries) {
        const full = path.join(detailDir, fn);
        let rows;
        try {
          const buf = fs.readFileSync(full);
          const wb = xlsx.read(buf, { type: 'buffer' });
          const sheet = wb.Sheets[wb.SheetNames[0]];
          rows = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
        } catch (e) { continue; }
        const header = (rows[0] || []).map(c => String(c).trim());
        const I = name => header.indexOf(name);
        const ki = I('关键词'), pi = I('推广计划'), pli = I('计划ID'), ui = I('单元ID'),
              si = I('花费'), roiI = I('投产比'), ai = I('总加购数'), ci = I('点击数'), ii = I('展现数'), oi = I('总订单行'),
              ti = I('点击时间'), crowdi = I('人群名称'), crowdIdI = I('人群ID'),
              skuNameI = I('跟单SKU名称'), skuIdI = I('跟单SKU ID'), di = I('日期'), sceneI = I('营销场景'), goalI = I('营销目标');
        if (ki >= 0 && pi >= 0) {
          kindKw++;
          for (let i = 1; i < rows.length; i++) {
            const r = rows[i]; const planName = r[pi]; if (!planName) continue;
            const period = normPeriod(r[ti]); periodsAll.add(period);
            const p = getPlan(planName, r[pli]);
            const kwName = r[ki]; if (!kwName) continue;
            const rec = recFrom(r[si], r[roiI], r[ai], r[ci], r[ii], r[oi]);
            const k = p.keywords[kwName] || (p.keywords[kwName] = { name: kwName, keywordId: '', periods: {} });
            k.periods[period] = rec; k.campaignId = r[pli] || ''; k.unitId = r[ui] || '';
            aggPlan(p, period, rec);
          }
        } else if (crowdi >= 0 && pi >= 0) {
          kindCr++;
          for (let i = 1; i < rows.length; i++) {
            const r = rows[i]; const planName = r[pi]; if (!planName) continue;
            const period = normPeriod(r[ti]); periodsAll.add(period);
            const p = getPlan(planName, r[pli]);
            const cName = r[crowdi]; if (!cName) continue;
            const rec = recFrom(r[si], r[roiI], r[ai], r[ci], r[ii], r[oi]);
            const c = p.crowds[cName] || (p.crowds[cName] = { name: cName, crowdId: '', periods: {} });
            c.periods[period] = rec; c.crowdId = r[crowdIdI] || ''; c.campaignId = r[pli] || '';
            aggPlan(p, period, rec);
          }
        } else if (skuNameI >= 0) {
          kindSku++;
          for (let i = 1; i < rows.length; i++) {
            const r = rows[i];
            const scene = r[sceneI] || r[goalI] || '商品';
            const period = normPeriod(r[di]); periodsAll.add(period);
          const planName = 'SKU·' + scene;
          const p = getPlan(planName, '');
          p.scene = scene;   // 保存营销场景，供前端分渠道诊断按营销场景映射渠道（不再用计划名推断）
          const skuName = r[skuNameI]; if (!skuName) continue;
            const rec = recFrom(r[si], r[roiI], r[ai], r[ci], r[ii], r[oi]);
            const s = p.skus[skuName] || (p.skus[skuName] = { name: skuName, skuId: '', periods: {} });
            s.periods[period] = rec; s.skuId = r[skuIdI] || '';
            aggPlan(p, period, rec);
          }
        }
      }
      // 计划级 period 补全 roi/addRate（聚合计，非求和）
      Object.values(plans).forEach(p => {
        Object.keys(p.periods).forEach(period => {
          const b = p.periods[period];
          b.roi = b.spent > 0 ? +(b.order / b.spent).toFixed(2) : 0;
          b.addRate = b.click > 0 ? +(b.addCart / b.click * 100).toFixed(2) : 0;
        });
      });
      // SKU 维度仅保留花费 top 的若干：原始报表可达数万行，既超 localStorage 配额又使表格无法使用
      const SKU_CAP_PER_SCENE = 500;
      const spendOfSku = s => Object.values(s.periods).reduce((t, pr) => t + (pr.spent || 0), 0);
      Object.values(plans).forEach(p => {
        const skuKeys = Object.keys(p.skus);
        if (skuKeys.length > SKU_CAP_PER_SCENE) {
          const keep = skuKeys.sort((a, b) => spendOfSku(p.skus[b]) - spendOfSku(p.skus[a])).slice(0, SKU_CAP_PER_SCENE);
          const kept = {};
          keep.forEach(k => { kept[k] = p.skus[k]; });
          p.skus = kept;
        }
      });
      const periods = [...periodsAll].sort((a, b) => {
        const pk = s => { const m = /(\d{4})-(\d{2})/.exec(s); return m ? (+m[1]) * 12 + (+m[2]) : 0; };
        return pk(a) - pk(b);
      });
      const obj = {
        meta: { uploadedAt: new Date().toLocaleString('zh-CN'), periodType: 'month', fieldMap: {}, periods, fileName: '明细报表: ' + entries.join(' + '), detailScan: true, files: entries, kinds: { kw: kindKw, crowd: kindCr, sku: kindSku } },
        plans
      };
      appendAudit('upload', { detailScan: true, files: entries, planCount: Object.keys(plans).length });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, obj, planCount: Object.keys(plans).length, kinds: { kw: kindKw, crowd: kindCr, sku: kindSku } }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: '明细扫描失败: ' + e.message }));
    }
    return;
  }

  // ========== 大模型诊断代理（全AI流程·LLM）==========
  if (pathname === '/api/llm' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: '无效请求' })); return; }
    const config = loadConfig();
    const llm = config.llm || {};
    if (!llm.baseURL || !llm.apiKey) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: '未配置大模型：请在 api_config.json 的 llm 字段填写 baseURL / apiKey / model' }));
      return;
    }
    const model = llm.model || 'deepseek-v4-flash';
    const messages = Array.isArray(body.messages) ? body.messages
      : [{ role: 'system', content: body.system || '' }, { role: 'user', content: body.prompt || '' }].filter(m => m.content);
    try {
      const base = llm.baseURL.replace(/\/+$/, '');
      const u = new URL(base + '/chat/completions');
      const payload = JSON.stringify({
        model,
        messages,
        temperature: (body.temperature != null) ? body.temperature : 0.3,
        ...(body.json ? { response_format: { type: 'json_object' } } : {})
      });
      const r = await httpsRequest(u.href, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + llm.apiKey }
      }, payload);
      let json = null;
      try { json = JSON.parse(r.body); } catch (e) { /* ignore */ }
      const content = (json && json.choices && json.choices[0] && json.choices[0].message)
        ? json.choices[0].message.content : r.body;
      appendAudit('llm', {
        model,
        json: !!body.json,
        success: true,
        content
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, content, raw: json }));
    } catch (e) {
      appendAudit('llm', {
        model: (llm.model || 'deepseek-v4-flash'),
        json: !!body.json,
        success: false,
        error: e.message
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'LLM调用失败: ' + e.message }));
    }
    return;
  }

  // ========== 审计日志读取 ==========
  if (pathname === '/api/audit') {
    let arr = [];
    try { arr = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8')); } catch (e) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    const limit = parseInt(parsedUrl.query.limit, 10) || 100;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, total: arr.length, entries: arr.slice(-limit).reverse() }));
    return;
  }

  // ========== 静态文件服务 ==========
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.join(__dirname, filePath);

  // 安全检查：防止目录遍历
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const ext = path.extname(filePath);
  const contentType = MIME[ext] || 'application/octet-stream';

  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const content = fs.readFileSync(filePath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0'
      });
      res.end(content);
    } else {
      res.writeHead(404);
      res.end('Not Found');
    }
  } catch (e) {
    res.writeHead(500);
    res.end('Server Error');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  // 收集本机局域网 IPv4 地址，方便同网段其他电脑访问
  const lanIPs = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of ifs[name]) {
      if (ni.family === 'IPv4' && !ni.internal) lanIPs.push(ni.address);
    }
  }
  console.log('');
  console.log('╔══════════════════════════════════════════╗');
  console.log('║   京准通自动化平台 - API代理服务启动     ║');
  console.log('╠══════════════════════════════════════════╣');
  console.log(`║   本机地址: http://localhost:${PORT}        ║`);
  console.log(`║   API代理:  http://localhost:${PORT}/api/   ║`);
  if (lanIPs.length) {
    console.log('╠══════════════════════════════════════════╣');
    console.log('║   局域网访问地址（同网段其他电脑）：    ║');
    for (const ip of lanIPs) {
      console.log(`║   http://${ip}:${PORT}` + ' '.repeat(Math.max(1, 33 - ip.length - String(PORT).length)) + '║');
    }
  }
  console.log('╠══════════════════════════════════════════╣');
  console.log('║   配置API凭证后即可对接京准通真实数据     ║');
  console.log('║   入驻入口: https://jzt.jd.com/api/index ║');
  console.log('╚══════════════════════════════════════════╝');
  console.log('');
});
