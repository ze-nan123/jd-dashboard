/**
 * 京准通(JZT) 京东营销开放平台 MCP 服务器
 *
 * 零依赖（仅 Node 内置模块），stdio 传输（newline-delimited JSON-RPC）。
 * 把 server.js 里的 JOS 签名/调用/token 续期逻辑封装成 MCP 工具，
 * 供 Agent 直接调用京准通营销 API。
 *
 * 运行：node jd_mcp_server.js
 * 凭证：默认读同目录 api_config.json；可用环境变量覆盖：
 *   JD_APP_KEY / JD_APP_SECRET / JD_ACCESS_TOKEN / JD_REFRESH_TOKEN
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const core = require('./jzt_core.js');

const JD_API_URL = 'https://api.jd.com/routerjson';
const CONFIG_FILE = path.join(__dirname, 'api_config.json');

// 时间戳 / 签名 / 口径 / 日期 / 指标 / 环比 统一来自 jzt_core.js（单一事实来源）

// ==================== 配置加载 / 持久化 ====================

function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { /* ignore */ }
  return {
    appKey: process.env.JD_APP_KEY || cfg.appKey || '',
    appSecret: process.env.JD_APP_SECRET || cfg.appSecret || '',
    accessToken: process.env.JD_ACCESS_TOKEN || cfg.accessToken || '',
    refreshToken: process.env.JD_REFRESH_TOKEN || cfg.refreshToken || '',
    pin: cfg.pin || ''
  };
}

function persistToken(accessToken, refreshToken) {
  // 仅在未用环境变量覆盖时写回 api_config.json，避免污染环境注入的凭证
  if (process.env.JD_ACCESS_TOKEN || process.env.JD_REFRESH_TOKEN) return;
  try {
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { /* ignore */ }
    if (accessToken) cfg.accessToken = accessToken;
    if (refreshToken) cfg.refreshToken = refreshToken;
    cfg.tokenUpdatedAt = Date.now();
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  } catch (e) { /* 持久化失败不影响调用 */ }
}

// ==================== 京准通 API 调用 ====================

async function callJztApi(method, params, config) {
  const requestParams = {
    method: method,
    app_key: config.appKey,
    access_token: config.accessToken,
    timestamp: core.beijingTimestamp(),
    v: '2.0',
    format: 'json',
    sign_method: 'md5',
    '360buy_param_json': JSON.stringify(params || {})
  };
  requestParams.sign = core.josSign(requestParams, config.appSecret);

  const body = Object.entries(requestParams)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const res = await fetch(JD_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error('京准通响应非 JSON: ' + text.slice(0, 200)); }
  return json;
}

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
  const u = `https://open-oauth.jd.com/oauth2/refresh_token?app_key=${config.appKey}` +
    `&app_secret=${config.appSecret}&grant_type=refresh_token&refresh_token=${encodeURIComponent(config.refreshToken)}`;
  const res = await fetch(u, { method: 'GET' });
  const data = await res.json();
  if (data.access_token) {
    config.accessToken = data.access_token;
    if (data.refresh_token) config.refreshToken = data.refresh_token;
    persistToken(data.access_token, data.refresh_token);
    return { success: true, accessToken: data.access_token };
  }
  return { success: false, message: data.error_description || data.msg || '刷新失败' };
}

/** 带自动续期的完整调用（失败识别 token 过期后刷新并重试一次） */
async function callWithRefresh(method, params) {
  const config = loadConfig();
  if (!config.appKey || !config.appSecret) {
    return { ok: false, error: '未配置 AppKey/AppSecret，请先完成京准通 API 授权' };
  }
  let result = await callJztApi(method, params, config);
  if (isTokenExpired(result) && config.refreshToken) {
    const rf = await refreshAccessToken(config);
    if (rf.success) result = await callJztApi(method, params, config);
  }
  if (result && result.error_response) {
    const er = result.error_response;
    return {
      ok: false,
      error: er.zh_desc || er.msg || er.code || JSON.stringify(er),
      raw: result
    };
  }
  return { ok: true, method: method, data: result };
}

// ==================== 高频报表便捷工具 ====================

const UJ = 'jingdong.ads.ibg.UniversalJosService.';

// 业务线别名 / 报表口径(reportBase) / 日期位移 / 数值转换 / 信封解析 均由 jzt_core.js 提供

/** 提取报表汇总行（ext 汇总优先，退而求其次 campaignId=0 汇总行） */
function getSummary(resp) {
  const d = core.getReturnData(resp);
  if (!d) return null;
  const ext = d.ext;
  if (ext && typeof ext === 'object' && (ext.SUMMARY_KEY === 'TOTAL_SUMMARY' || ('cost' in ext && 'impressions' in ext))) return ext;
  const datas = Array.isArray(d.datas) ? d.datas : (Array.isArray(d.data) ? d.data : null);
  if (Array.isArray(datas)) {
    const sum = datas.find(r => r && (String(r.campaignId) === '0' || r.SUMMARY_KEY === 'TOTAL_SUMMARY'));
    if (sum) return sum;
    if (datas.length === 1) return datas[0];
  }
  return ext || null;
}

// ==================== MCP 工具定义 ====================

const TOOLS = [
  {
    name: 'jd_call',
    description:
      '调用京准通(JZT)京东营销开放平台(JOS)任意 API 方法。传入方法名 method 与业务参数 params，' +
      '自动完成 JOS 签名、东八区时间戳、access_token 自动续期。这是通用入口，覆盖京准通全部接口' +
      '（报表/计划/单元/关键词/人群/账户等），例如 ' +
      'jingdong.ads.ibg.UniversalJosService.sku.query（智能投放SKU报表，参数需 startDay/endDay 格式 yyyy-MM-dd、businessType=134217728）、' +
      'jingdong.financeopenapi.subaccount.allbalance.get（账户余额）。返回完整 JSON 响应。',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', description: 'JOS 方法名，例如 jingdong.ads.ibg.UniversalJosService.sku.query' },
        params: { type: 'object', description: '业务参数对象（对应 360buy_param_json），例如 {"startDay":"2026-08-01","endDay":"2026-08-01","businessType":134217728}' }
      },
      required: ['method']
    }
  },
  {
    name: 'jd_balance',
    description:
      '查询京准通账户余额（jingdong.financeopenapi.subaccount.allbalance.get）。' +
      '用于测试 API 连接是否正常，或查看各子账户余额。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'jd_account_report',
    description:
      '京准通渠道/账户维度日报（account.query）。date 默认昨天（yyyy-MM-dd）。' +
      'businessType 支持数字或别名：2/kuaiche=搜索快车、1/hudong=互动、16777216/tuijian=推荐、134217728/zhineng=智能投放、256/zhanwai=站外。' +
      '返回花费/展现/点击/加购/成交笔/成交额等汇总指标。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '日期 yyyy-MM-dd，默认昨天' },
        businessType: { description: '业务线：数字或别名（kuaiche/hudong/tuijian/zhineng/zhanwai）' },
        page: { type: 'number', description: '页码，默认1' },
        pageSize: { type: 'number', description: '每页条数，默认200' }
      }
    }
  },
  {
    name: 'jd_campaign_report',
    description:
      '京准通计划维度日报（campaign.query），可按 businessType 聚合、按 campaignType 过滤（如 28=推荐广告商品成交）。' +
      'date 默认昨天；businessType 别名同 jd_account_report。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '日期 yyyy-MM-dd，默认昨天' },
        businessType: { description: '业务线：数字或别名' },
        campaignType: { type: 'number', description: '可选，营销场景类型，如 28=推荐广告商品成交' },
        page: { type: 'number', description: '页码，默认1' },
        pageSize: { type: 'number', description: '每页条数，默认200' }
      }
    }
  },
  {
    name: 'jd_sku_report',
    description:
      '京准通 SKU 维度日报（sku.query，仅智能投放支持）。businessType 默认 zhineng(134217728)，可按 campaignId 收窄。' +
      '返回 skuId/skuBrandName/cost/clicks/impressions/CTR/totalOrderROI/totalOrderSum/totalOrderCnt 等。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '日期 yyyy-MM-dd，默认昨天' },
        businessType: { description: '默认 zhineng(134217728)' },
        campaignId: { description: '可选，计划ID，收窄到单个计划' },
        page: { type: 'number', description: '页码，默认1' },
        pageSize: { type: 'number', description: '每页条数，默认200' }
      }
    }
  },
  {
    name: 'jd_swa_report',
    description:
      '京准通全站营销账户日报（swa.account.query）。date 默认昨天。返回全站营销汇总指标。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '日期 yyyy-MM-dd，默认昨天' },
        page: { type: 'number', description: '页码，默认1' },
        pageSize: { type: 'number', description: '每页条数，默认100' }
      }
    }
  },
  {
    name: 'jd_cpd_position',
    description:
      '京准通品牌合约/品专广告位报表（cpd.position）。campaignType 必填（如 23=搜索品专）。' +
      'date 默认昨天。返回品专排期/广告位的花费与展现。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '日期 yyyy-MM-dd，默认昨天' },
        campaignType: { description: '必填，如 23=搜索品专' },
        page: { type: 'number', description: '页码，默认1' },
        pageSize: { type: 'number', description: '每页条数，默认1000' }
      },
      required: ['campaignType']
    }
  },
  {
    name: 'jd_keyword_list',
    description:
      '计划级关键词列表与效果（jingdong.ads.dsp.rtb.keyword.list.v2）。campaignId 必填，返回该计划下关键词的出价 keywordPCPrice/keywordWlPrice、' +
      '花费 cost、展现 impressions、点击 clicks、成交额 totalOrderSum、ROI totalOrderROI、所属单元 groupName 等。' +
      'date 默认昨天，campaignType 默认 2=搜索快车。用于关键词调价前的数据拉取。',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { description: '计划ID，必填' },
        date: { type: 'string', description: '日期 yyyy-MM-dd，默认昨天' },
        campaignType: { type: 'number', description: '营销类型，默认 2=搜索快车' },
        page: { type: 'number', description: '页码，默认1' },
        pageSize: { type: 'number', description: '每页条数，默认100' }
      },
      required: ['campaignId']
    }
  },
  {
    name: 'jd_dmp_crowd',
    description:
      'DMP 人群包资产列表（jingdong.dmp.common.crowd.query）。crowdTabType 必填（人群类型页签，如 "1"/"2"/"3"，具体枚举以京准通 DMP 资产库页签为准）。' +
      '该接口为 {data,system} 信封结构，返回 crowdId/crowdName/crowdType 等。',
    inputSchema: {
      type: 'object',
      properties: {
        crowdTabType: { description: '人群类型页签，必填' },
        page: { type: 'number', description: '页码，默认1' },
        pageSize: { type: 'number', description: '每页条数，默认50' }
      },
      required: ['crowdTabType']
    }
  },
  {
    name: 'jd_account_compare',
    description:
      '京准通账户环比：拉取 account.query 的 date 与前一天汇总，计算花费/展现/点击/加购/成交笔数/成交额/ROI 的环比变化。' +
      'date 默认昨天，businessType 别名同 jd_account_report（默认 kuaiche=搜索快车）。用于每日日报的「环比」标注。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '日期 yyyy-MM-dd，默认昨天' },
        businessType: { description: '业务线：数字或别名，默认 kuaiche=搜索快车' }
      }
    }
  },
  {
    name: 'jd_token_info',
    description:
      '查看当前京准通 API 凭证/Token 状态（AppKey 是否配置、access_token / refresh_token 是否就绪，均脱敏不泄露密钥），' +
      '以及绑定的 pin 店铺名。可在调用报授权错时先排查凭证。',
    inputSchema: { type: 'object', properties: {} }
  }
];

// ==================== MCP 工具执行 ====================

async function executeTool(name, args) {
  const config = loadConfig();
  switch (name) {
    case 'jd_call': {
      const method = args && args.method;
      if (!method || typeof method !== 'string') {
        return { ok: false, error: '缺少必要参数 method（JOS 方法名）' };
      }
      return callWithRefresh(method, (args && args.params) || {});
    }
    case 'jd_balance':
      return callWithRefresh('jingdong.financeopenapi.subaccount.allbalance.get', {});
    case 'jd_account_report':
      return callWithRefresh(UJ + 'account.query',
        core.reportBase(args && args.date, args && args.businessType,
          { page: args && args.page, pageSize: args && args.pageSize }));
    case 'jd_campaign_report':
      return callWithRefresh(UJ + 'campaign.query',
        core.reportBase(args && args.date, args && args.businessType,
          { campaignType: args && args.campaignType, page: args && args.page, pageSize: args && args.pageSize }));
    case 'jd_sku_report':
      return callWithRefresh(UJ + 'sku.query',
        core.reportBase(args && args.date, (args && args.businessType) || 'zhineng',
          { campaignId: args && args.campaignId, page: args && args.page, pageSize: args && args.pageSize }));
    case 'jd_swa_report':
      return callWithRefresh(UJ + 'swa.account.query', {
        startDay: core.normDate(args && args.date),
        endDay: core.normDate(args && args.date),
        swaAccountLevel: 'user',
        clickOrOrderDay: 15,
        page: (args && args.page) || 1,
        pageSize: (args && args.pageSize) || 100,
        isDaily: false,
        isDownload: false,
        granularity: 0
      });
    case 'jd_cpd_position': {
      const ct = args && args.campaignType;
      if (!ct) return { ok: false, error: '缺少 campaignType（如 23=搜索品专）' };
      return callWithRefresh(UJ + 'cpd.position', {
        startDay: core.normDate(args && args.date),
        endDay: core.normDate(args && args.date),
        campaignType: ct,
        clickOrOrderDay: 15,
        clickOrOrderCaliber: 0,
        page: (args && args.page) || 1,
        pageSize: (args && args.pageSize) || 1000,
        isDaily: false
      });
    }
    case 'jd_keyword_list': {
      const cid = args && args.campaignId;
      if (!cid) return { ok: false, error: '缺少 campaignId（计划ID）' };
      const d = core.normDate(args && args.date);
      return callWithRefresh('jingdong.ads.dsp.rtb.keyword.list.v2', {
        data: {
          campaignId: cid,
          startDay: d + ' 00:00:00',
          endDay: d + ' 23:59:59',
          clickOrOrderDay: 0,
          clickOrOrderCaliber: 0,
          campaignType: (args && args.campaignType) || 2,
          page: (args && args.page) || 1,
          pageSize: (args && args.pageSize) || 100
        },
        system: { authType: '0' }
      });
    }
    case 'jd_dmp_crowd': {
      const ct = args && args.crowdTabType;
      if (!ct) return { ok: false, error: '缺少 crowdTabType（人群类型页签，如 "1"/"2"/"3"）' };
      return callWithRefresh('jingdong.dmp.common.crowd.query', {
        data: {
          crowdTabType: ct,
          pageIndex: (args && args.page) || 1,
          pageSize: (args && args.pageSize) || 50
        },
        system: { authType: '0' }
      });
    }
    case 'jd_account_compare': {
      const date = core.normDate(args && args.date);
      const prev = core.shiftDay(date, -1);
      const bt = (args && args.businessType) || 'kuaiche';
      const [todayResp, prevResp] = await Promise.all([
        callWithRefresh(UJ + 'account.query', core.reportBase(date, bt, {})),
        callWithRefresh(UJ + 'account.query', core.reportBase(prev, bt, {}))
      ]);
      const today = todayResp.ok ? getSummary(todayResp.data) : null;
      const pv = prevResp.ok ? getSummary(prevResp.data) : null;
      const mk = (key) => {
        const cur = today ? core.numOrNull(today[key]) : null;
        const pp = pv ? core.numOrNull(pv[key]) : null;
        return { today: cur, prev: pp, changePct: core.pctDelta(cur, pp) };
      };
      return {
        ok: true,
        date: date,
        prevDate: prev,
        businessType: String(bt),
        metrics: {
          cost: mk('cost'),
          impressions: mk('impressions'),
          clicks: mk('clicks'),
          totalCartCnt: mk('totalCartCnt'),
          totalOrderCnt: mk('totalOrderCnt'),
          totalOrderSum: mk('totalOrderSum'),
          totalOrderROI: mk('totalOrderROI')
        }
      };
    }
    case 'jd_token_info': {
      const mask = (s) => {
        if (!s) return '未配置';
        if (s.length <= 6) return '已配置（过短）';
        return s.slice(0, 4) + '****' + s.slice(-4);
      };
      return {
        ok: true,
        appKey: config.appKey ? ('配置: ' + mask(config.appKey)) : '未配置',
        accessToken: config.accessToken ? '就绪' : '缺失',
        refreshToken: config.refreshToken ? '就绪' : '缺失',
        pin: config.pin || '未绑定',
        note: '凭证均脱敏展示，不会泄露秘钥'
      };
    }
    default:
      return { ok: false, error: '未知工具: ' + name };
  }
}

// ==================== MCP stdio 协议 ====================

const SERVER_INFO = { name: 'jd-jzt-mcp', version: '1.0.0' };

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function replyError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

async function handleMessage(msg) {
  // 通知（无 id）不回复
  if (typeof msg.id === 'undefined') return;

  const { id, method } = msg;

  if (method === 'initialize') {
    reply(id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO
    });
    return;
  }
  if (method === 'ping') {
    reply(id, {});
    return;
  }
  if (method === 'tools/list') {
    reply(id, { tools: TOOLS });
    return;
  }
  if (method === 'tools/call') {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    try {
      const data = await executeTool(name, args);
      const text = JSON.stringify(data);
      // 响应体过大时截断，避免撑爆上下文（保留足够数据供分析）
      const MAX = 400000;
      const content = text.length > MAX
        ? text.slice(0, MAX) + '\n…[响应过大，已截断前 ' + MAX + ' 字符]'
        : text;
      reply(id, {
        content: [{ type: 'text', text: content }],
        isError: !data.ok
      });
    } catch (e) {
      reply(id, {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }],
        isError: true
      });
    }
    return;
  }
  replyError(id, -32601, 'Method not found: ' + method);
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  line = line.trim();
  if (!line) return;
  let msg;
  try { msg = JSON.parse(line); } catch (e) { return; }
  handleMessage(msg).catch((e) => {
    if (typeof msg.id !== 'undefined') {
      reply(id_fallback(msg), { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }], isError: true });
    }
  });
});

function id_fallback(msg) { return msg && msg.id; }