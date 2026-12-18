#!/usr/bin/env node
/**
 * roi_potential_alert.js —— 关键词 / 人群「高 ROI 低消耗」机会推送（飞书纯文本）
 *
 * 与 roi_unified_alert.js（低效侧）互为镜像：
 *   低效侧：花费 ≥ minSpend 且 ROI <  maxRoi → 该降价/该停
 *   高潜侧：花费 ≤ maxSpend 且 ROI ≥  minRoi → 有钱能使鬼推磨，可提价/扩量
 *
 * 口径：T-7 ~ 当天（8 个自然日，含当日），按对象聚合（词按 word、人群按 dmpId），
 *       一条只给「花费 + ROI」，不推卡片、不写回。
 *
 * 用法：
 *   node roi_potential_alert.js                       # 演练：只打印不发送
 *   node roi_potential_alert.js --send                # 发送到飞书群
 *   node roi_potential_alert.js --send --force        # 当日重发
 *   node roi_potential_alert.js --days=7 --minRoi=8 --maxSpend=300 --top=12
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const lib = require('./roi_alert_lib.js');

const log = lib.makeLogger('roi-potential');
const OUT_DIR = path.join(__dirname, 'data', 'roi_potential_daily');
const STATE_PATH = path.join(__dirname, 'data', 'roi_potential_alert_state.json');

function getJson(pathname, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(lib.API_BASE + pathname, res => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', d => { s += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(s)); }
        catch (e) { reject(new Error('返回非 JSON（HTTP ' + res.statusCode + '）：' + s.slice(0, 200))); }
      });
    });
    req.setTimeout(timeoutMs || 300000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};
const metrics = x => '花费 ' + lib.money(x.spend) + ' · ROI ' + lib.roi(x.roi);

/* ---------------- 取数：拉全量后本地过滤 ---------------- */

async function fetchKind(kind, opts) {
  const qs = '/api/roi-data?type=' + kind
    + '&days=' + opts.days
    + '&end=' + encodeURIComponent(opts.end)
    + '&minSpend=0&maxRoi=999999&limit=0';
  const d = await getJson(qs);
  if (!d || d.ok === false) throw new Error(kind + ' 快照失败：' + JSON.stringify(d).slice(0, 200));
  const hits = (d.data && d.data[kind] && d.data[kind].hits) || [];
  const sum = (d.summary || {})[kind] || {};
  return { range: d.range, account: d.account, source: (d.sources || {})[kind], hits, summary: sum };
}

/** 高潜：花费在 (0, maxSpend] 且 ROI ≥ minRoi */
const pick = (hits, opts) => hits
  .filter(x => lib.num(x.spend) > 0 && lib.num(x.spend) <= opts.maxSpend && lib.num(x.roi) >= opts.minRoi)
  .sort((a, b) => lib.num(b.roi) - lib.num(a.roi));

/** 对照：同期低效侧规模（只用于一行对比，不进明细） */
const lowSide = hits => {
  const g = hits.filter(x => lib.num(x.spend) > 0 && lib.num(x.roi) < 8);
  return { count: g.length, spend: g.reduce((s, x) => s + lib.num(x.spend), 0) };
};

/* ---------------- 文本 ---------------- */

function block(name, hits, top, labelOf) {
  const spend = hits.reduce((s, x) => s + lib.num(x.spend), 0);
  const gmv = hits.reduce((s, x) => s + lib.num(x.gmv), 0);
  const head = '【' + name + ' ' + hits.length + ' · 花费 ' + lib.money(spend) +
    ' · ROI ' + lib.roi(spend > 0 ? gmv / spend : 0) + '】';
  if (!hits.length) return head + '\n（本轮无符合条件的对象）';
  const rows = hits.slice(0, top).map((x, i) => (i + 1) + '. ' + labelOf(x) + ' · ' + metrics(x));
  if (hits.length > top) rows.push('…另有 ' + (hits.length - top) + ' 条（明细见落盘文件）');
  return [head].concat(rows).join('\n');
}

function buildText(d, opts) {
  const kw = d.kw, dmp = d.dmp;
  const kwPick = pick(kw.hits, opts);
  const dmpPick = pick(dmp.hits, opts);
  const kwLow = lowSide(kw.hits), dmpLow = lowSide(dmp.hits);
  const num = lib.num;

  const parts = [
    '高潜机会 · ' + d.range.end.slice(5),
    d.range.start + ' ~ ' + d.range.end + '（近 ' + opts.days + ' 天，含当日）｜ 花费 ≤ ' +
      lib.money(opts.maxSpend) + ' 且 ROI ≥ ' + opts.minRoi,
    '命中：' + kwPick.length + ' 个词 / ' + dmpPick.length + ' 条人群',
    '',
    block('关键词', kwPick, opts.top, x => clip(x.name, 24)),
    '',
    block('人群', dmpPick, opts.top, x => clip(x.name, 26)),
    '',
    '对照（同期低效侧）：词 ' + kwLow.count + ' 个 ROI<8 吃掉 ' + lib.money(kwLow.spend) +
      '；人群 ' + dmpLow.count + ' 条 ROI<8 吃掉 ' + lib.money(dmpLow.spend),
    '建议：这些对象效率高但预算窄，可提价/扩量；花费 ≤ ' + lib.money(opts.maxSpend) +
      ' ｜ ROI ≥ ' + opts.minRoi + '，按对象聚合（不含 SKU）。'
  ];

  const failed = ['kw', 'dmp'].filter(k => ((d.sources || {})[k] || {}).source === 'error');
  if (failed.length) parts.push('', '⚠️ ' + failed.map(t => t.toUpperCase()).join(' / ') + ' 取数失败，本轮该项缺失');
  parts.push('', '明细：' + path.basename(path.join(OUT_DIR, 'potential_' + d.range.end + '.json')));
  return parts.join('\n');
}

/* ---------------- 卡片模式：推「提价/提溢价」可操作卡片 ---------------- */

/**
 * --cards：关键词、人群各推**两张卡**（低效降一张 / 高效提一张）。
 * 两张卡各有自己的 token 与 pending 文件（回调按 token 定位，互不干扰），
 * 拆开后每张卡的对象/计划数减半，所有计划都能带上输入框。
 * 做法：先各跑一次低效提案 + 一次高潜提案（都 dryRun 不推卡），再按方向拆成两张卡。
 */
function splitPending(kind, tpl, items, direction, send) {
  const token = crypto.randomBytes(6).toString('hex');
  const p = Object.assign({}, tpl, {
    token: token,
    direction: direction,
    status: 'pending',
    dryRun: !send,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    items: items,
    adjusted: {},
    appliedMembers: {},
    cardTitle: titleOf(kind, direction, (tpl.range && tpl.range.end) || '')
  });
  delete p.pausedPlanKeys;
  delete p.__path;
  const pendingPath = path.join(path.dirname(tpl.__path), 'pending_' + token + '.json');
  fs.writeFileSync(pendingPath, JSON.stringify(p, null, 2), 'utf8');
  return { token: token, pending: p, pendingPath: pendingPath, count: items.length };
}

function titleOf(kind, direction, end) {
  const mmdd = String(end || '').slice(5);
  if (direction === 'up') return (kind === 'kw' ? '关键词高效提价' : '人群高效提溢价') + ' · ' + mmdd;
  return (kind === 'kw' ? '关键词低效降价' : '人群低效降溢价') + ' · ' + mmdd;
}

/** 把一张「低效+高效」合并批次就地拆成两张独立 pending（今天已在群里的合并卡用它改造） */
function splitMerged(kind, pendingPath, send) {
  const p = Object.assign(JSON.parse(fs.readFileSync(pendingPath, 'utf8')), { __path: pendingPath });
  const downItems = (p.items || []).filter(x => x.dir !== 'up').map(x => Object.assign({}, x, { dir: 'down' }));
  const upItems = (p.items || []).filter(x => x.dir === 'up').map(x => Object.assign({}, x, { dir: 'up' }));
  const outs = [];
  if (downItems.length) outs.push(splitPending(kind, p, downItems, 'down', send));
  if (upItems.length) outs.push(splitPending(kind, p, upItems, 'up', send));
  return outs;
}

/** 对象级去重键：词用 word、人群用 dmpId，兼容 key / id */
const itemKey = x => String(x && (x.key != null ? x.key : (x.word != null ? x.word : (x.dmpId != null ? x.dmpId : x.id))) || '');

/**
 * 读两个临时批次，各自按方向拆成独立 pending（带 __path 便于定位同目录）。
 * 2026-12-12 修复：低效侧按「ROI<maxRoi 的行」筛、高效侧按「ROI≥minRoi 的行」筛，
 * 同一对象（词/人群）的不同单元行可能分别落进两侧，导致同一对象同时收到
 * 「降价」和「提价」两张自相矛盾的卡。这里做对象级互斥去重：低效优先保留
 * （止损优先），从高效侧剔除已进低效卡的对象。
 */
function splitBoth(kind, downRes, upRes, send) {
  const downP = Object.assign(JSON.parse(fs.readFileSync(downRes.pendingPath, 'utf8')), { __path: downRes.pendingPath });
  const upP = Object.assign(JSON.parse(fs.readFileSync(upRes.pendingPath, 'utf8')), { __path: upRes.pendingPath });
  const downItems = (downP.items || []).map(x => Object.assign({}, x, { dir: 'down' }));
  const rawUp = (upP.items || []).map(x => Object.assign({}, x, { dir: 'up' }));
  const downKeys = new Set(downItems.map(itemKey));
  const upItems = rawUp.filter(x => !downKeys.has(itemKey(x)));
  const removed = rawUp.length - upItems.length;
  if (removed) log(kind + ' 跨卡去重：高效侧剔除 ' + removed + ' 个同时命中低效侧的对象（低效优先保留）');
  const outs = [];
  if (downItems.length) outs.push(splitPending(kind, downP, downItems, 'down', send));
  if (upItems.length) outs.push(splitPending(kind, upP, upItems, 'up', send));
  // 临时批次不再需要（卡片与回调只认拆开后的 token）
  for (const p of [downRes.pendingPath, upRes.pendingPath]) {
    try { fs.unlinkSync(p); } catch (e) {}
  }
  return outs;
}

async function runCards(a) {
  const maxN = Math.max(1, Math.min(20, Math.round(lib.num(a.top) || 10)));
  const base = Object.assign({}, a, { dryRun: true, max: maxN });
  const kwMod = require('./kw_roi_alert.js');
  const dmpMod = require('./dmp_roi_alert.js');
  const cardMod = require('./roi_adjust_card.js');
  const conf = lib.loadAlertConf(a);
  const btnMode = lib.hasAppChannel() ? 'callback' : 'url';
  log('卡片模式：关键词 / 人群 各两张（低效降、高效提分开）｜' + (a.send ? '真实推送' : '演练不推送'));

  const out = { mode: 'cards', sent: !!a.send, buttonMode: btnMode };
  for (const pair of [['kw', kwMod], ['dmp', dmpMod]]) {
    const kind = pair[0], mod = pair[1];
    const downRes = await mod.propose(Object.assign({}, base));
    const upRes = await mod.proposePotential(Object.assign({}, base, { potential: true }));
    const cards = splitBoth(kind, downRes, upRes, !!a.send);

    out[kind] = { cards: [] };
    if (!cards.length) {
      log(kind + ' 无候选（低效 0 / 高效 0），跳过发卡');
      out[kind].card = 'skipped-empty';
      continue;
    }
    for (const c of cards) {
      const built = cardMod.buildAdjustCard(kind, c.pending, {
        mode: btnMode, adjusted: {}, title: c.pending.cardTitle, direction: c.pending.direction
      });
      out[kind].cards.push({ dir: c.pending.direction, token: c.token, count: c.count, title: c.pending.cardTitle, forms: built.stats.forms, els: built.stats.els, pendingPath: c.pendingPath });
      if (a.send) {
        await lib.sendCardRaw(conf, built.card, log);
        log(kind + ' ' + c.pending.cardTitle + ' 已推送：' + c.count + ' 个对象，输入框 ' + built.stats.forms + ' 个');
      }
    }
  }
  console.log(JSON.stringify(out, null, 2));
  return out;
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const a = lib.parseArgs(process.argv.slice(2));
  if (a.cards) return runCards(a);
  const conf = lib.loadAlertConf(a);
  const opts = {
    days: Math.max(1, Math.min(90, Math.round(lib.num(a.days != null ? a.days : conf.days))) || 7),
    end: /^\d{4}-\d{2}-\d{2}$/.test(String(a.end || '')) ? String(a.end) : lib.beijingToday(),
    minRoi: lib.num(a.minRoi != null ? a.minRoi : a.minROI) || 8,
    maxSpend: lib.num(a.maxSpend != null ? a.maxSpend : 300) || 300,
    top: Math.max(1, Math.min(50, Math.round(lib.num(a.top) || 12)))
  };

  await lib.ensureServer(log);
  log('取数：近 ' + opts.days + ' 天至 ' + opts.end + '｜ROI ≥ ' + opts.minRoi + ' ｜花费 ≤ ' + lib.money(opts.maxSpend));
  const [kw, dmp] = await Promise.all([fetchKind('kw', opts), fetchKind('dmp', opts)]);
  const d = { range: kw.range, account: kw.account, kw, dmp, sources: { kw: kw.source, dmp: dmp.source } };

  const kwPick = pick(kw.hits, opts);
  const dmpPick = pick(dmp.hits, opts);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const detailPath = path.join(OUT_DIR, 'potential_' + d.range.end + '.json');
  lib.saveJson(detailPath, {
    generatedAt: new Date().toISOString(),
    account: d.account,
    range: d.range,
    filter: { minRoi: opts.minRoi, maxSpend: opts.maxSpend, days: opts.days },
    kw: { total: kw.summary.total || kw.hits.length, picked: kwPick.length, hits: kwPick },
    dmp: { total: dmp.summary.total || dmp.hits.length, picked: dmpPick.length, hits: dmpPick },
    lowSide: { kw: lowSide(kw.hits), dmp: lowSide(dmp.hits) }
  });

  const text = buildText(d, opts);
  const summary = {
    account: d.account, range: [d.range.start, d.range.end],
    kw: kwPick.length, dmp: dmpPick.length,
    kwSpend: Math.round(kwPick.reduce((s, x) => s + lib.num(x.spend), 0) * 100) / 100,
    dmpSpend: Math.round(dmpPick.reduce((s, x) => s + lib.num(x.spend), 0) * 100) / 100,
    detailPath
  };
  console.log(JSON.stringify(summary, null, 2));

  if (!a.send) {
    log('演练完成，未发送。消息正文如下：');
    process.stdout.write('\n' + text + '\n\n');
    return summary;
  }

  const state = lib.loadJson(STATE_PATH, {});
  if (!a.force && state[d.range.end]) {
    log('当日已发送过（' + state[d.range.end] + '），跳过；--force 可强制重发');
    return summary;
  }

  const sendRes = await lib.sendTextRaw(conf, text, log);
  state[d.range.end] = new Date().toISOString();
  lib.saveJson(STATE_PATH, state);
  log('飞书发送成功（via ' + (sendRes && sendRes.via) + '）：' + d.range.end + ' ｜ 词 ' + summary.kw + ' / 人群 ' + summary.dmp);
  return summary;
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch(e => { console.error('[roi-potential] FATAL: ' + (e && e.stack || e)); process.exit(1); });
}

module.exports = { main, buildText, fetchKind, pick, splitPending, splitBoth, splitMerged, titleOf, itemKey };
