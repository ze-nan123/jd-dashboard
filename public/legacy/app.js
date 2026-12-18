'use strict';
/* 旧版看板批 1：只读路由壳 + 首页/账户报表/效果报表/订单明细/账户中心。 */

const state = {
  meta: null,
  pages: null,
  page: 'home',
  asOf: null,
  home: { search: '', status: 'all' },
  dc: { start: '', end: '' },
  dcAcc: { dim: 'channel', expanded: {}, showCols: false, window: 0, caliber: 'click', orderType: 'all', target: 'all', cols: { share: true, roi: true, cpc: true, clicks: true, impressions: true, orders: true, gmv: true, days: true } },
  dcEff: { dim: 'product', all: false, showCols: false, cols: { share: true, roi: true, cpc: true, clicks: true, impressions: true, orders: true, gmv: true, extra: true } },
  insight: { roi: 2, cost: '' },
  effectDim: 'channel',
  orders: { page: 1, pageSize: 20, search: '' },
  kc: { sort: 'cost', order: 'desc', search: '', status: 'all', scene: 'all', selected: [] },
  plan: { id: '', tab: 'units', data: null },
  kw: { sort: 'cost', order: 'desc', search: '', page: 1, selected: {} },
  dmp: { sort: 'cost', order: 'desc', page: 1, category: 'all' },
  sku: { order: 'cost', selected: {}, creativePage: 1 },
  zw: { media: 'tencent', sort: 'cost', order: 'desc' },
  ind: { section: 'whole' },
  apiq: { q: '', module: 'all', page: 1 },
  acct: { account: '' },
  auto: { kind: 'all', status: 'all', search: '', sort: 'priority', order: 'asc', page: 1, selected: {} },
  expanded: { kuaiche: true, datacenter: false },
  seq: 0
};

const STATIC_NAV = [
  { type: 'item', id: 'home', label: '首页', icon: '🏠' },
  { type: 'group', label: '投放产品' },
  { type: 'expand', id: 'kuaiche', label: '快车', icon: '🚗', children: [
    { id: 'kc-goods', label: '商品推广', pageId: 'kc-goods-jxt' },
    { id: 'kc-shop', label: '店铺推广', pageId: 'kc-shop-top' },
    { id: 'kc-campaign', label: '活动推广', pageId: 'kc-campaign-normal' },
    { id: 'kc-content', label: '内容推广', pageId: 'kc-content-live' }
  ] },
  { type: 'item', id: 'zhanwai', label: '站外广告', icon: '📡' },
  { type: 'group', label: '数据' },
  { type: 'expand', id: 'datacenter', label: '数据中心', icon: '📊', children: [
    { id: 'dc-account', label: '账户报表', pageId: 'dc-account' },
    { id: 'dc-effect', label: '效果报表', pageId: 'dc-effect' }
  ] },
  { type: 'item', id: 'industry', label: '行业大盘', icon: '📈' },
  { type: 'group', label: '工具' },
  { type: 'item', id: 'dmp', label: 'DMP人群管理', icon: '👥' },
  { type: 'item', id: 'kwords', label: '关键词管理', icon: '🔑' },
  { type: 'item', id: 'sku', label: 'SKU创意管理', icon: '🎨' },
  { type: 'item', id: 'automation', label: '自动调整中心', icon: '🤖' },
  { type: 'group', label: '账户' },
  { type: 'item', id: 'account', label: '账户中心', icon: '👤' },
  { type: 'item', id: 'api', label: '营销API', icon: '🔌' }
];

const STATIC_PAGES = ['home', 'kc-goods-jxt', 'kc-goods-keyword', 'kc-goods-smart', 'kc-goods-crowd',
  'kc-goods-shopall', 'kc-goods-newprod', 'kc-goods-newcust', 'kc-shop-top', 'kc-shop-belt',
  'kc-campaign-normal', 'kc-campaign-theme', 'kc-content-live', 'kc-content-video', 'zhanwai',
  'dc-account', 'dc-effect', 'dc-order', 'dc-insight', 'industry', 'dmp', 'kwords', 'sku',
  'automation', 'ai-tuner', 'account', 'api'];

const PAGE_TITLES = {
  home: '首页', zhanwai: '站外广告', 'dc-account': '账户报表', 'dc-effect': '效果报表',
  'dc-order': '订单明细报表', 'dc-insight': '洞察报表', industry: '行业大盘', dmp: 'DMP人群管理',
  kwords: '关键词管理', sku: 'SKU创意管理', automation: '自动调整中心', 'ai-tuner': 'AI 调优',
  account: '账户中心', api: '营销API'
};

const IMPLEMENTED = ['home', 'dc-account', 'dc-effect', 'dc-order', 'account',
  'kc-goods-keyword', 'kc-goods-smart', 'kc-goods-crowd', 'kc-goods-shopall', 'kc-goods-newprod',
  'kc-goods-newcust', 'kc-shop-top', 'kc-shop-belt', 'kc-campaign-normal', 'kc-campaign-theme',
  'kc-content-live', 'kc-content-video', 'kwords', 'dmp', 'sku', 'automation'];

function $(id) { return document.getElementById(id); }
function esc(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function num(v, digits) {
  if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return '—';
  return Number(v).toLocaleString('zh-CN', { maximumFractionDigits: digits === undefined ? 0 : digits });
}
function money(v) {
  if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return '—';
  return '¥' + Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function pct(v, digits) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const x = Number(v);
  return (x <= 1 ? x * 100 : x).toFixed(digits === undefined ? 1 : digits) + '%';
}
function roiText(v) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(2);
}
function cpcText(v) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : '¥' + Number(v).toFixed(2);
}
function todayMonthStart() {
  const d = state.asOf || new Date().toISOString().slice(0, 10);
  return d.slice(0, 7) + '-01';
}
function reportEnd() {
  const d = state.asOf ? new Date(state.asOf + 'T00:00:00Z') : new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function api(url) {
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  if (!r.ok) {
    const msg = (j && (j.error && j.error.message || j.message)) || ('HTTP ' + r.status);
    throw new Error(msg);
  }
  return j;
}

function pageTitle(id) {
  return (state.pages && state.pages.pageTitles && state.pages.pageTitles[id]) || PAGE_TITLES[id] || id;
}
function isPage(id) {
  const list = (state.pages && state.pages.pageIds) || STATIC_PAGES;
  return list.includes(id);
}
function aliasPage(id) {
  if (id === 'kuaiche') return 'home';
  if (id === 'datacenter') return 'dc-account';
  if (id === 'kc-goods') return 'kc-goods-jxt';
  if (id === 'kc-shop') return 'kc-shop-top';
  if (id === 'kc-campaign') return 'kc-campaign-normal';
  if (id === 'kc-content') return 'kc-content-live';
  return id;
}

/* 快车场景 Tab：hash 形如 #/kc-goods-keyword?scene=keyword，切换不跳路由 */
function hashParts() {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  const qi = raw.indexOf('?');
  const path = qi >= 0 ? raw.slice(0, qi) : raw;
  let scene = '';
  if (qi >= 0) {
    try { scene = new URLSearchParams(raw.slice(qi + 1)).get('scene') || ''; } catch (e) { scene = ''; }
  }
  return { path: aliasPage(path), scene: scene };
}

function kcSceneKey(id) {
  return String(id || '').replace(/^kc-(goods|shop|campaign|content)-/, '');
}

function kcPageForScene(scene, basePage) {
  if (!scene) return null;
  const group = basePage && String(basePage).indexOf('kc-') === 0 ? kcTabGroup(basePage) : 'goods';
  const hit = (KC_TAB_GROUPS[group] || []).find(t => kcSceneKey(t.id) === scene);
  return hit ? hit.id : null;
}

function kcSceneClick(id) {
  const target = String(id || '');
  if (!isPage(target) || target.indexOf('kc-') !== 0) return;
  if (target === state.page) return;
  state.page = target;
  state.expanded.kuaiche = true;
  if (window.history && history.replaceState) {
    history.replaceState(null, '', '#/' + target + '?scene=' + kcSceneKey(target));
  } else {
    location.hash = '#/' + target + '?scene=' + kcSceneKey(target);
  }
  renderNav();
  updateHeader();
  renderPage();
}

async function init() {
  try {
    const [meta, pages] = await Promise.all([api('/api/meta'), api('/api/legacy/pages')]);
    state.meta = meta;
    state.pages = pages;
  } catch (e) {
    $('content').innerHTML = '<div class="legacy-loading">加载失败：' + esc(e.message) + ' <button class="btn btn-default btn-sm" onclick="init()">重试</button></div>';
    return;
  }
  state.asOf = (state.meta.asOfOptions && state.meta.asOfOptions[0] && state.meta.asOfOptions[0].date) || null;
  state.dc.start = todayMonthStart();
  state.dc.end = reportEnd();
  const sel = $('reportDate');
  if (sel) {
    sel.innerHTML = (state.meta.asOfOptions || []).map(o => '<option value="' + esc(o.date) + '">' + esc(o.date) + '</option>').join('');
    if (state.asOf) sel.value = state.asOf;
  }
  $('acctName').textContent = state.meta.accountKey === 'default' ? '京东广告账户' : (state.meta.accountKey || '京东广告账户');
  $('sysStatusText').textContent = state.meta.dataSource === 'http' ? '真实数据 · 只读' : '数据源：' + state.meta.dataSource;
  renderDataBanner();
  const hp = hashParts();
  let startPage = isPage(hp.path) ? hp.path : 'home';
  const byScene = kcPageForScene(hp.scene, startPage);
  if (byScene) startPage = byScene;
  state.page = startPage;
  if (state.page.indexOf('kc-') === 0) state.expanded.kuaiche = true;
  if (state.page.indexOf('dc-') === 0) state.expanded.datacenter = true;
  renderNav();
  updateHeader();
  renderPage();
  window.addEventListener('hashchange', () => {
    const p = hashParts();
    let id = p.path;
    const bySc = kcPageForScene(p.scene, id);
    if (bySc) id = bySc;
    if (isPage(id) && id !== state.page) {
      state.page = id;
      renderNav();
      updateHeader();
      renderPage();
    }
  });
  window.addEventListener('resize', () => {
    if (window.__legacyHomeChart) window.__legacyHomeChart.resize();
    if (window.__legacyHomeDonut) window.__legacyHomeDonut.resize();
  });
}

function toggleSidebar() {
  const sb = $('sidebar');
  if (sb) sb.classList.toggle('open');
}

function renderNav() {
  const nav = (state.pages && state.pages.nav) || STATIC_NAV;
  const expanded = state.expanded;
  let html = '';
  for (const item of nav) {
    if (item.type === 'group') {
      html += '<div class="nav-group-title">' + esc(item.label) + '</div>';
    } else if (item.type === 'expand') {
      const open = !!expanded[item.id];
      const active = (item.id === 'kuaiche' && state.page.indexOf('kc-') === 0) ||
        (item.id === 'datacenter' && state.page.indexOf('dc-') === 0);
      html += '<div class="nav-item ' + (active ? 'active ' : '') + (open ? 'expanded' : '') +
        '" onclick="toggleNavExpand(\'' + esc(item.id) + '\')" data-nav="' + esc(item.id) + '">' +
        '<span class="nav-icon">' + esc(item.icon || '') + '</span><span>' + esc(item.label) + '</span>' +
        '<span class="nav-arrow">▶</span></div>';
      if (open) {
        html += '<div class="nav-sub open">';
        for (const ch of item.children || []) {
          const chActive = item.id === 'kuaiche'
            ? state.page.indexOf(ch.id) === 0
            : state.page === ch.pageId || (ch.pageId === 'dc-account' && (state.page === 'dc-order' || state.page === 'dc-insight'));
          html += '<div class="nav-sub-item ' + (chActive ? 'active' : '') + '" data-nav="' + esc(ch.id) +
            '" onclick="navigate(\'' + esc(ch.pageId) + '\')">' + esc(ch.label) + '</div>';
        }
        html += '</div>';
      }
    } else {
      const active = state.page === item.id;
      html += '<div class="nav-item ' + (active ? 'active' : '') + '" data-nav="' + esc(item.id) +
        '" onclick="navigate(\'' + esc(item.id) + '\')" title="' + esc(item.label) + '">' +
        '<span class="nav-icon">' + esc(item.icon || '') + '</span><span>' + esc(item.label) + '</span></div>';
    }
  }
  $('sidebarNav').innerHTML = html;
}

function toggleNavExpand(id) {
  state.expanded[id] = !state.expanded[id];
  renderNav();
}

function navigate(id) {
  const target = aliasPage(String(id || 'home'));
  if (!isPage(target)) return;
  state.page = target;
  if (target.indexOf('kc-') === 0) state.expanded.kuaiche = true;
  if (target.indexOf('dc-') === 0) state.expanded.datacenter = true;
  if (location.hash !== '#/' + target) location.hash = '#/' + target;
  renderNav();
  updateHeader();
  renderPage();
  const sb = $('sidebar');
  if (sb && window.innerWidth < 900) sb.classList.remove('open');
}

function updateHeader() {
  const id = state.page;
  let text = esc(pageTitle(id));
  if (id.indexOf('kc-') === 0) {
    const group = id.indexOf('kc-goods') === 0 ? '商品推广' : id.indexOf('kc-shop') === 0 ? '店铺推广' :
      id.indexOf('kc-campaign') === 0 ? '活动推广' : '内容推广';
    text = '快车<span class="legacy-breadcrumb-sep">/</span>' + esc(group);
  } else if (id.indexOf('dc-') === 0) {
    text = '数据中心<span class="legacy-breadcrumb-sep">/</span>' + esc(pageTitle(id));
  }
  $('breadcrumb').innerHTML = text;
}

function renderDataBanner() {
  const el = $('dataBanner');
  if (!el) return;
  const m = state.meta || {};
  const raw = m.dataSource || 'unknown';
  const src = raw === 'http' ? '真实库（http）' : raw === 'mock' ? '模拟数据（mock）' : '未知（' + raw + '）';
  const asOf = state.asOf || m.asOf || '—';
  const range = state.dc.start && state.dc.end ? state.dc.start + ' ~ ' + state.dc.end : '—';
  el.innerHTML = '<b>数据源</b> ' + esc(src) +
    '<span class="sep">|</span><b>只读</b> <span class="ro">是</span>' +
    '<span class="sep">|</span><b>写回</b> <span class="wo">关闭</span>' +
    '<span class="sep">|</span><b>报告日</b> ' + esc(asOf) +
    '<span class="sep">|</span><b>口径</b> 当月累计（' + esc(range) + '）';
}

function setReportDate(v) {
  state.asOf = v;
  state.dc.start = todayMonthStart();
  state.dc.end = reportEnd();
  state.orders.page = 1;
  renderDataBanner();
  renderPage();
}

function renderPage() {
  const c = $('content');
  const seq = ++state.seq;
  c.innerHTML = '<div class="legacy-loading">加载中…</div>';
  const id = state.page;
  let p;
  try {
    if (id === 'home') p = renderHome(seq);
    else if (id === 'dc-account') p = renderAccountReport(seq);
    else if (id === 'dc-effect') p = renderEffect(seq);
    else if (id === 'dc-insight') p = renderInsight(seq);
    else if (id === 'zhanwai') p = renderZhanwai(seq);
    else if (id === 'industry') p = renderIndustry(seq);
    else if (id === 'api') p = renderApi(seq);
    else if (id === 'dc-order') p = renderOrders(seq);
    else if (id === 'account') p = renderAccountCenter(seq);
    else if (id.indexOf('kc-') === 0) p = renderKcPage(seq, id);
    else if (id === 'kwords') p = renderKwords(seq);
    else if (id === 'dmp') p = renderDmp(seq);
    else if (id === 'sku') p = renderSku(seq);
    else if (id === 'automation') p = renderAutomation(seq);
    else p = renderPlaceholder(seq, id);
  } catch (e) {
    renderPageError(seq, e);
    return;
  }
  if (p && typeof p.catch === 'function') p.catch(e => renderPageError(seq, e));
  return p;
}

function errorBox(title, e) {
  const msg = String((e && e.message) || e || '未知错误');
  const m = msg.match(/no such table:\s*([A-Za-z0-9_.]+)/i);
  if (m) {
    return emptyBox('数据库缺表，待重采',
      '缺少表 <code>' + esc(m[1]) + '</code>；执行 npm run collect:legacy 补齐后刷新。本页不使用模拟数据。',
      '<button class="btn btn-default btn-sm" onclick="renderPage()">重试</button>');
  }
  return emptyBox(title, esc(msg), '<button class="btn btn-default btn-sm" onclick="renderPage()">重试</button>');
}

function renderPageError(seq, e) {
  if (seq !== state.seq) return;
  const msg = String((e && e.message) || e || '未知错误');
  const m = msg.match(/no such table:\s*([A-Za-z0-9_.]+)/i);
  const table = m ? m[1] : '';
  const title = pageTitle(state.page);
  $('content').innerHTML = pageHead(title, table ? '数据库缺表，待重采' : '接口异常，已降级', '<span class="legacy-chip gray">只读降级</span>') +
    '<div class="panel"><div class="panel-body"><div class="empty-hint legacy-empty">' +
    '<h3>' + (table ? '数据库缺表，待重采' : '页面加载失败') + '</h3>' +
    '<p>' + esc(msg) + '</p>' +
    '<p class="legacy-muted">' + (table
      ? '缺少表 <code>' + esc(table) + '</code>；执行 npm run collect:legacy 补齐后刷新。本页不使用模拟数据。'
      : '接口暂时不可用；本页不使用模拟数据。') + '</p>' +
    '<button class="btn btn-default btn-sm" style="margin-top:10px;" onclick="renderPage()">重试</button>' +
    '</div></div></div>';
}

function pageHead(title, desc, extra) {
  return '<div class="jzt-page-header" style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;">' +
    '<div><div class="jzt-page-title">' + esc(title) + '</div><div class="jzt-page-subtitle">' + esc(desc || '') + '</div></div>' +
    '<div>' + (extra || '') + '</div></div>';
}
function panel(title, body, extraClass) {
  return '<div class="panel ' + (extraClass || '') + '"><div class="panel-header"><h3>' + title + '</h3></div><div class="panel-body">' + body + '</div></div>';
}
function emptyBox(title, desc, action) {
  return '<div class="panel"><div class="panel-body"><div class="empty-hint legacy-empty"><h3>' + esc(title) + '</h3><p>' + (desc || '') + '</p>' + (action || '') + '</div></div></div>';
}
function statCard(label, value, note, color, cls) {
  return '<div class="stat-card ' + (cls || '') + '"><div class="s-label">' + esc(label) + '</div><div class="s-value" style="' +
    (color ? 'color:' + color + ';' : '') + '">' + value + '</div><div class="s-change">' + esc(note || '') + '</div></div>';
}

function table(headers, rows, opts) {
  const o = opts || {};
  if (!rows || !rows.length) return '<div class="empty-hint legacy-empty"><h3>' + esc(o.emptyTitle || '暂无数据') + '</h3><p>' + (o.emptyDesc || '当前筛选条件下没有记录。') + '</p></div>';
  const head = headers.map(h => '<th' + (h.num ? ' class="numeric"' : '') + '>' + esc(h.label) + '</th>').join('');
  const body = rows.map((r, i) => '<tr' + (o.rowAttr ? ' ' + o.rowAttr(r) : '') + '>' + headers.map(h => {
    const v = h.render ? h.render(r, i) : esc(r[h.key]);
    return '<td' + (h.num ? ' class="numeric"' : '') + '>' + (v === undefined || v === null || v === '' ? '—' : v) + '</td>';
  }).join('') + '</tr>').join('');
  return '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
}

function emptyTable(headers, title, desc) {
  const head = headers.map(h => '<th' + (h.num ? ' class="numeric"' : '') + '>' + esc(h.label) + '</th>').join('');
  return '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr>' + head + '</tr></thead><tbody>' +
    '<tr><td colspan="' + headers.length + '" style="text-align:center;padding:44px 16px;">' +
    '<div style="font-size:14px;font-weight:600;color:var(--text);margin-bottom:6px;">' + esc(title) + '</div>' +
    '<div class="legacy-muted">' + esc(desc) + '</div></td></tr></tbody></table></div>';
}

function tabs(items, active) {
  return '<div class="jd-tabs mb-16">' + items.map(t =>
    '<div class="jd-tab ' + (t.id === active ? 'active' : '') + '" onclick="navigate(\'' + esc(t.id) + '\')">' + esc(t.label) + '</div>'
  ).join('') + '</div>';
}
function dcTabs(active) {
  return tabs([
    { id: 'dc-account', label: '账户报表' },
    { id: 'dc-effect', label: '效果报表' },
    { id: 'dc-order', label: '订单明细报表' },
    { id: 'dc-insight', label: '洞察报表' }
  ], active);
}

function dateToolbar(start, end, onchangePrefix) {
  return '<div class="legacy-toolbar">' +
    '<label>开始 <input type="date" class="search-input" value="' + esc(start) + '" onchange="' + onchangePrefix + 'Start(this.value)"></label>' +
    '<label>结束 <input type="date" class="search-input" value="' + esc(end) + '" onchange="' + onchangePrefix + 'End(this.value)"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="' + onchangePrefix + 'Apply()">查询</button>' +
    '<span class="legacy-muted">团队口径：当月累计；渠道/品类 TOP5；品专独立</span></div>';
}

function cpdPanel(cpd, factor) {
  if (!cpd) return emptyBox('品专', '当前区间无品专数据。品专不参与渠道/品类排名。');
  const positions = cpd.positions || [];
  const rows = positions.map(p => ({
    name: p.name || p.position,
    cost: p.cost,
    impressions: p.impressions !== undefined ? p.impressions : p.exposure,
    clicks: p.clicks,
    ctr: p.ctr,
    cpc: p.cpc,
    days: p.days
  }));
  const body = '<div class="stat-row cols-4" style="margin-bottom:12px;">' +
    statCard('品专消耗', money(cpd.cost), '独立区域，不参与排名', 'var(--jd-red)') +
    statCard('品专曝光', num(cpd.impressions !== undefined ? cpd.impressions : cpd.exposure), '', '') +
    statCard('品专点击', num(cpd.clicks), '', '') +
    statCard('品专 ROI', roiText(cpd.roi) + (factor ? ' · 系数 ' + factor : ''), '按 GMV 折算系数', '') +
    '</div>' +
    (rows.length ? table([
      { key: 'name', label: '品专位置' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'impressions', label: '曝光', num: true, render: r => num(r.impressions) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
      { key: 'ctr', label: 'CTR', num: true, render: r => pct(r.ctr) },
      { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) }
    ], rows) : '<div class="empty-hint legacy-empty">品专合计存在，但当前区间没有位置明细。</div>');
  return panel('🎯 品专（独立）', body);
}

async function renderHome(seq) {
  let d;
  try { d = await api('/api/legacy/home?asof=' + encodeURIComponent(state.asOf)); }
  catch (e) { if (seq === state.seq) $('content').innerHTML = pageHead('首页', '当月累计', '') + errorBox('首页加载失败', e); return; }
  if (seq !== state.seq) return;
  const total = d.totals || {};
  const channelRows = (d.channels || []).map(c => Object.assign({}, c, { detail: c }));
  const categoryRows = (d.categories || []).map(c => Object.assign({}, c, { detail: c }));
  const caliber = '口径 当月累计 · 点击 · 不含赠品 · 成交订单';
  let html = '<div class="toolbar home-toolbar">' +
    '<span class="caliber-chip">' + esc(caliber) + '</span><span class="spacer"></span>' +
    '<label>报告日 <select class="search-input" id="reportDate" style="width:128px;" onchange="setReportDate(this.value)">' +
    (state.meta.asOfOptions || []).map(o => '<option value="' + esc(o.date) + '"' + (o.date === d.asOf ? ' selected' : '') + '>' + esc(o.date) + '</option>').join('') +
    '</select></label>' +
    '<span class="legacy-muted">区间 ' + esc(d.start) + ' ~ ' + esc(d.end) + '（' + num(d.days) + ' 天）</span></div>';
  html += '<div class="stat-row cols-7">' +
    statCard('💰 累计消耗', money(total.cost), '含品专；渠道 + 品专勾稽', null, 'is-core') +
    statCard('📦 广告 GMV', money(total.gmv), '含品专 GMV 折算', null, 'is-core') +
    statCard('📈 全站 ROI', roiText(total.roi), 'GMV / 消耗', null, 'is-core') +
    statCard('👆 点击量', num(total.clicks), '') +
    statCard('💸 CPC', cpcText(total.cpc), '') +
    statCard('🚗 渠道消耗', money(d.channelTotal), '不含品专') +
    statCard('🎯 品专消耗', money(d.cpd && d.cpd.cost), '独立，不参与排名') +
    '</div>';
  const topChannels = channelRows.filter(c => Number(c.cost) > 0).slice(0, 5);
  const palette = ['#e4393c', '#1890ff', '#722ed1', '#fa8c16', '#13c2c2'];
  const breakdown = topChannels.map((c, i) =>
    '<div class="product-breakdown-row"><span class="product-breakdown-dot" style="background:' + palette[i % palette.length] + ';"></span>' +
    '<span class="product-breakdown-name" title="' + esc(c.name) + '">' + esc(c.name) + '</span>' +
    '<span class="product-breakdown-value">' + money(c.cost) + '</span>' +
    '<span class="product-breakdown-pct">' + pct(c.share) + '</span></div>').join('');
  html += '<div class="chart-row">' +
    panel('📈 近 ' + num(d.days) + ' 天消耗趋势（日消耗柱 / 累计线，计划口径）', '<div class="chart-canvas-wrap"><div id="homeTrendChart" style="height:235px;"></div></div>') +
    panel('🎯 渠道消耗占比',
      '<div class="chart-product-wrap"><div class="chart-product-canvas"><div id="homeChannelChart" style="height:235px;"></div></div>' +
      '<div class="product-breakdown">' + (breakdown || '<p class="legacy-muted">暂无渠道数据</p>') + '</div></div>') +
    '</div>';
  const cp = d.campaigns || { rows: [], campaigns: 0, days: 0, totalCost: 0 };
  const q = (state.home.search || '').trim().toLowerCase();
  const planRows = (cp.rows || []).filter(r => !q || String(r.name || '').toLowerCase().indexOf(q) >= 0 || String(r.id || '').indexOf(q) >= 0)
    .map(r => Object.assign({}, r, { share: cp.totalCost > 0 ? r.cost / cp.totalCost : 0 }));
  html += '<div class="panel home-plan" style="margin-top:16px;"><div class="panel-header"><h3>📋 全部投放计划概览 ' +
    '<span class="legacy-muted" style="font-weight:400;">共 ' + num(cp.campaigns) + ' 个计划</span></h3>' +
    '<div class="panel-tools">' +
    '<select class="search-input" disabled title="计划状态字段当前未采集"><option>全部计划状态（未采集）</option></select>' +
    '<input class="search-input" id="homePlanSearch" placeholder="搜索计划名称 / ID" value="' + esc(state.home.search) + '">' +
    '<button class="btn btn-default btn-sm" onclick="homePlanSearch()">搜索</button>' +
    '</div></div><div class="panel-body no-padding">' +
    table([
      { key: 'name', label: '计划名称', render: r => '<div class="plan-name">' + esc(r.name) + '</div><div class="plan-sub">ID ' + esc(r.id) + ' · 点击查看详情</div>' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'share', label: '占比', num: true, render: r => pct(r.share) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
      { key: 'orders', label: '订单', num: true, render: r => num(r.orders) },
      { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'op', label: '操作', render: r => '<button class="btn btn-default btn-sm" onclick="kcOpenPlan(\'' + esc(r.id) + '\')">详情</button>' }
    ], planRows, { emptyTitle: '暂无计划数据', emptyDesc: '当前区间没有 campaign.query 采集结果，先执行 npm run collect:legacy。' }) +
    '</div></div>';
  html += '<div class="legacy-split" style="margin-top:16px;">' +
    panel('🏷️ 品类消耗 TOP5', (categoryRows.length ? table([
      { key: 'name', label: '品类' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'share', label: '占比', num: true, render: r => pct(r.share) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) }
    ], categoryRows, {}) : emptyBox('品类映射缺失',
      '当前品类映射率 0%，未映射消耗单列不摊分；可在 SKU 页导入货号映射（CSV）或补 dim.sku_category_map。',
      '<button class="btn btn-primary btn-sm" onclick="navigate(\'sku\')">去导入货号映射</button>'))) +
    panel('📋 采集与口径状态', table([
      { key: 'name', label: '任务' },
      { key: 'status', label: '状态', render: r => '<span class="legacy-chip ' + (r.status === '成功' ? '' : 'gray') + '">' + esc(r.status) + '</span>' },
      { key: 'rows', label: '行数', num: true, render: r => num(r.rows) + ' / ' + num(r.expectedRows) },
      { key: 'lastSync', label: '最后同步' }
    ], d.status || [])) +
    '</div>';
  html += '<div style="margin-top:16px;">' + cpdPanel(d.cpd, d.caliber && d.caliber.cpdGmvFactor) + '</div>';
  html += '<p class="legacy-muted" style="margin-top:16px;">基线：' + esc(d.baselineLabel || '—') +
    '；大盘消耗 = 渠道 ' + money(d.channelTotal) + ' + 品专 ' + money(d.cpd && d.cpd.cost) +
    '；品类映射覆盖率 ' + pct(d.mappedRate) + '。计划列表来自 campaign.query 日采集，与渠道口径独立。</p>';
  $('content').innerHTML = html;
  window.__legacyHomeChannels = channelRows;
  drawHomeTrend(d.trend || []);
  drawHomeChannelDonut(topChannels, d.channelTotal);
}

function homePlanSearch() {
  const el = $('homePlanSearch');
  state.home.search = el ? el.value : '';
  renderPage();
}

function drawHomeChannelDonut(channels, totalCost) {
  const el = $('homeChannelChart');
  if (!el || !window.echarts || !channels.length) return;
  if (window.__legacyHomeDonut) { try { window.__legacyHomeDonut.dispose(); } catch (e) {} }
  const palette = ['#e4393c', '#1890ff', '#722ed1', '#fa8c16', '#13c2c2'];
  const chart = window.echarts.init(el);
  window.__legacyHomeDonut = chart;
  chart.setOption({
    tooltip: { trigger: 'item', valueFormatter: v => money(v) },
    series: [{
      type: 'pie', radius: ['55%', '78%'], center: ['50%', '50%'], avoidLabelOverlap: true,
      itemStyle: { borderColor: '#fff', borderWidth: 2 },
      label: { show: true, fontSize: 10, formatter: p => p.percent >= 3 ? p.percent.toFixed(1) + '%' : '' },
      labelLine: { length: 8, length2: 6 },
      data: channels.map((c, i) => ({ name: c.name, value: c.cost, itemStyle: { color: palette[i % palette.length] } }))
    }],
    graphic: [{
      type: 'text', left: 'center', top: '44%',
      style: { text: money(totalCost), fontSize: 15, fontWeight: 700, fill: '#1a1a2e', textAlign: 'center' }
    }, {
      type: 'text', left: 'center', top: '54%',
      style: { text: '渠道总消耗', fontSize: 10, fill: '#5b6472', textAlign: 'center' }
    }]
  });
}

function drawHomeTrend(trend) {
  const el = $('homeTrendChart');
  if (!el || !window.echarts || !trend.length) return;
  if (window.__legacyHomeChart) { try { window.__legacyHomeChart.dispose(); } catch (e) {} }
  const chart = window.echarts.init(el);
  window.__legacyHomeChart = chart;
  chart.setOption({
    tooltip: { trigger: 'axis', valueFormatter: v => money(v) },
    legend: { data: ['日消耗', '累计消耗'], right: 0, top: 0, textStyle: { fontSize: 11 } },
    grid: { left: 8, right: 12, top: 36, bottom: 8, containLabel: true },
    xAxis: { type: 'category', data: trend.map(t => String(t.date).slice(5)), axisLabel: { fontSize: 10 } },
    yAxis: [{ type: 'value', axisLabel: { formatter: v => '¥' + (v >= 10000 ? (v / 10000).toFixed(0) + 'w' : v), fontSize: 10 } }],
    series: [
      { name: '日消耗', type: 'bar', data: trend.map(t => t.dayCost), itemStyle: { color: '#e4393c' }, barMaxWidth: 18 },
      { name: '累计消耗', type: 'line', data: trend.map(t => t.cum), smooth: true, symbolSize: 4, itemStyle: { color: '#1890ff' }, yAxisIndex: 0 }
    ]
  });
}

function showChannelDetail(i) {
  const c = (window.__legacyHomeChannels || [])[i];
  if (!c) return;
  openModal('渠道详情 · ' + c.name,
    '<div class="stat-row cols-3">' + statCard('消耗', money(c.cost), '') + statCard('GMV', money(c.gmv), '') +
    statCard('ROI', roiText(c.roi), '') + '</div>' +
    table([
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'impressions', label: '曝光', num: true, render: r => num(r.impressions) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
      { key: 'share', label: '占比', num: true, render: r => pct(r.share) },
      { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) }
    ], [c]));
}

function openModal(title, body) {
  const box = $('modalBox');
  box.innerHTML = '<div class="modal-header"><h3>' + esc(title) + '</h3><button class="legacy-modal-close" onclick="closeModal()">✕</button></div><div class="panel-body">' + body + '</div>';
  $('modalOverlay').classList.add('show');
}
function closeModal() {
  $('modalOverlay').classList.remove('show');
  $('modalBox').innerHTML = '';
}

/** 右侧详情抽屉（只读，不遮住左侧导航的判断也不需要） */
function openDrawer(title, body) {
  let el = $('legacyDrawer');
  if (!el) {
    el = document.createElement('div');
    el.id = 'legacyDrawer';
    el.className = 'legacy-drawer';
    document.body.appendChild(el);
  }
  el.innerHTML = '<div class="legacy-drawer-head"><h3>' + esc(title) + '</h3>' +
    '<button class="legacy-modal-close" onclick="closeDrawer()">✕</button></div>' +
    '<div class="legacy-drawer-body">' + body + '</div>';
  el.classList.add('show');
}
function closeDrawer() {
  const el = $('legacyDrawer');
  if (el) { el.classList.remove('show'); el.innerHTML = ''; }
}

function downloadCsv(filename, headers, rows) {
  const lines = [headers.map(h => h.label).join(',')];
  for (const r of rows) {
    lines.push(headers.map(h => {
      const v = h.csv ? h.csv(r) : r[h.key];
      const s = String(v === null || v === undefined ? '' : v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(','));
  }
  const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
}

function dcSetStart(v) { state.dc.start = v; }
function dcSetEnd(v) { state.dc.end = v; }
function dcStart(v) { dcSetStart(v); }
function dcEnd(v) { dcSetEnd(v); }
function dcApply() { state.orders.page = 1; renderPage(); }

async function renderAccountReport(seq) {
  const dim = state.dcAcc.dim;
  const a = state.dcAcc;
  const url = '/api/legacy/dc/account?dim=' + encodeURIComponent(dim) +
    '&start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end) +
    '&window=' + a.window + '&caliber=' + a.caliber + '&orderType=' + a.orderType + '&target=' + a.target;
  let d;
  try { d = await api(url); }
  catch (e) { if (seq === state.seq) $('content').innerHTML = pageHead('账户报表', '10 维明细 × 转化周期', '<span class="legacy-chip">只读</span>') + dcTabs('dc-account') + errorBox('账户报表加载失败', e); return; }
  if (seq !== state.seq) return;
  const t = d.totals || {};
  const cols = state.dcAcc.cols;
  const dimTabs = '<div class="jd-tabs mb-16">' + (d.dims || []).map(x =>
    '<div class="jd-tab ' + (dim === x.key ? 'active' : '') + '" onclick="dcAccDim(\'' + x.key + '\')">' + esc(x.label) + '</div>').join('') + '</div>';

  const headers = [{ key: 'name', label: '维度值' }].concat(
    dim === 'channel' || dim === 'category' ? [{ key: 'cost', label: '消耗', num: true, render: r => money(r.cost) }]
      : [{ key: 'id', label: dim === 'keyword' ? '关键词' : 'ID', render: r => esc(r.id) }]
  );
  // 列设置：按顺序拼接可见列
  if (cols.share) headers.push({ key: 'share', label: '占比', num: true, render: r => pct(r.share) });
  headers.push({ key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) });
  if (cols.cpc) headers.push({ key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) });
  if (cols.clicks) headers.push({ key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) });
  if (cols.impressions) headers.push({ key: 'impressions', label: '曝光', num: true, render: r => num(r.impressions) });
  if (cols.orders) headers.push({ key: 'orders', label: '订单', num: true, render: r => num(r.orders) });
  if (cols.gmv) headers.push({ key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) });
  if (cols.days) headers.push({ key: 'days', label: '有数据天数', num: true, render: r => num(r.days) });

  let html = pageHead('账户报表', '10 维明细 × 转化周期 / 口径 / 订单类型 / 营销目标 · ' + d.start + ' ~ ' + d.end + '（' + d.days + ' 天）· 共 ' + num(d.rowCount) + ' 行', '<span class="legacy-chip">只读</span>');
  html += dcTabs('dc-account') + dimTabs + dateToolbar(state.dc.start, state.dc.end, 'dc');
  html += '<div class="legacy-toolbar" style="gap:8px;">' +
    '<label>转化周期 <select class="search-input" onchange="dcAccSet(\'window\',this.value)">' +
    (d.windows || [0, 1, 3, 7, 15, 30]).map(w => '<option value="' + w + '"' + (Number(a.window) === Number(w) ? ' selected' : '') + '>' + (w === 0 ? '当天' : w + ' 天') + '</option>').join('') + '</select></label>' +
    '<label>归因口径 <select class="search-input" onchange="dcAccSet(\'caliber\',this.value)">' +
    '<option value="click"' + (a.caliber === 'click' ? ' selected' : '') + '>点击</option>' +
    '<option value="order"' + (a.caliber === 'order' ? ' selected' : '') + '>下单</option></select></label>' +
    '<label>订单类型 <select class="search-input" onchange="dcAccSet(\'orderType\',this.value)">' +
    '<option value="all"' + (a.orderType === 'all' ? ' selected' : '') + '>全部</option>' +
    '<option value="valid"' + (a.orderType === 'valid' ? ' selected' : '') + '>有效（已完成/已付款）</option>' +
    '<option value="canceled"' + (a.orderType === 'canceled' ? ' selected' : '') + '>已取消</option></select></label>' +
    '<label>营销目标 <select class="search-input" onchange="dcAccSet(\'target\',this.value)">' +
    (d.targets || [{ key: 'all', label: '全部' }]).map(t => '<option value="' + esc(t.key) + '"' + (String(a.target) === String(t.key) ? ' selected' : '') + '>' + esc(t.label) + '</option>').join('') + '</select></label>' +
    '<button class="btn btn-primary btn-sm" onclick="renderPage()">重算</button>' +
    '<button class="btn btn-default btn-sm" onclick="dcAccLive()">实时查询（不落库）</button>' +
    '<span class="legacy-muted">' + esc(d.orderRecalcReason || '') + '</span></div>';
  html += '<div class="stat-row cols-4">' +
    statCard('合计消耗', money(t.cost), dim + ' 维度') +
    statCard('合计 GMV', money(t.gmv), '') +
    statCard('ROI', roiText(t.roi), 'GMV / 消耗') +
    statCard('CPC', cpcText(t.cpc), '点击 ' + num(t.clicks)) +
    '</div>';
  html += '<div class="legacy-toolbar">' +
    '<button class="btn btn-default btn-sm" onclick="dcAccToggleCols()">列设置</button>' +
    '<button class="btn btn-default btn-sm" onclick="dcAccExport()">导出 CSV</button>' +
    (dim === 'creative' || dim === 'crowd' || dim === 'delivery' ? '<span class="legacy-muted">点击行首 ▶ 可按天展开（前 100 行）。</span>' : '') +
    '</div>';
  if (state.dcAcc.showCols) {
    html += '<div class="panel" style="margin-bottom:12px;"><div class="panel-body">' +
      [['share', '占比'], ['roi', 'ROI'], ['cpc', 'CPC'], ['clicks', '点击'], ['impressions', '曝光'], ['orders', '订单'], ['gmv', 'GMV'], ['days', '有数据天数']]
        .map(([k, l]) => '<label style="margin-right:14px;font-size:13px;"><input type="checkbox" ' + (cols[k] ? 'checked' : '') +
          ' onchange="dcAccCol(\'' + k + '\',this.checked)"> ' + l + '</label>').join('') +
      '<span class="legacy-muted">（表头与 CSV 均按当前列设置）</span></div></div>';
  }
  if (d.blockedReason) {
    html += emptyBox('该维度组合 blocked', esc(d.blockedReason));
  } else {
    html += panel('📊 ' + (d.dims.find(x => x.key === dim) || {}).label + '明细', dcAccTable(d, headers, cols));
  }
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.note || '') + '</p>';
  $('content').innerHTML = html;
  window.__dcAccData = d;
  window.__dcAccHeaders = headers;
}

function dcAccTable(d, headers, cols) {
  const rows = d.rows || [];
  if (!rows.length) return '<div class="empty-hint legacy-empty"><h3>当前维度没有数据</h3><p>可换维度或调整日期区间。</p></div>';
  const head = '<th style="width:28px;"></th>' + headers.map(h => '<th' + (h.num ? ' class="numeric"' : '') + '>' + esc(h.label) + '</th>').join('');
  const body = rows.map(r => {
    const expanded = !!state.dcAcc.expanded[r.id];
    let tr = '<tr class="dc-acc-row" onclick="dcAccToggleRow(\'' + esc(r.id) + '\')">' +
      '<td>' + (r.dailyAvailable ? (expanded ? '▼' : '▶') : '') + '</td>' +
      headers.map(h => '<td' + (h.num ? ' class="numeric"' : '') + '>' + (h.render ? h.render(r) : esc(r[h.key])) + '</td>').join('') + '</tr>';
    if (expanded && r.daily) {
      tr += '<tr><td></td><td colspan="' + headers.length + '" style="background:#fafafa;padding:8px 12px;">' +
        '<div class="legacy-muted" style="margin-bottom:6px;">按天明细（' + r.daily.length + ' 天）</div>' +
        '<table class="jd-table"><thead><tr><th>日期</th><th class="numeric">消耗</th><th class="numeric">点击</th><th class="numeric">曝光</th><th class="numeric">订单</th><th class="numeric">GMV</th></tr></thead><tbody>' +
        r.daily.map(x => '<tr><td>' + esc(x.date) + '</td><td class="numeric">' + money(x.cost) + '</td><td class="numeric">' + num(x.clicks) +
          '</td><td class="numeric">' + num(x.impressions) + '</td><td class="numeric">' + num(x.orders) + '</td><td class="numeric">' + money(x.gmv) + '</td></tr>').join('') +
        '</tbody></table></td></tr>';
    }
    return tr;
  }).join('');
  return '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
}

function dcAccDim(k) { state.dcAcc.dim = k; state.dcAcc.expanded = {}; renderPage(); }
function dcAccSet(k, v) {
  state.dcAcc[k] = k === 'window' ? Number(v) : v;
  state.dcAcc.expanded = {};
  renderPage();
}
async function dcAccLive() {
  const a = state.dcAcc;
  openModal('实时查询（不落库）', '<div class="legacy-loading">调用京东只读接口…</div>');
  const res = await autoPost('/api/legacy/dc/live-query', {
    dim: a.dim, start: state.dc.start, end: state.dc.end,
    window: a.window, caliber: a.caliber, target: a.target
  });
  const d = res.data || {};
  if (d.blocked) {
    openModal('实时查询 blocked', '<div class="panel" style="border-left:4px solid var(--jd-red);"><div class="panel-body">' +
      '<p><strong>接口：</strong><code>' + esc(d.method || '—') + '</code></p>' +
      '<p style="color:var(--jd-red);">' + esc(d.reason || '无权限') + '</p>' +
      '<p class="legacy-muted">本次没有写库，也没有用本地数据冒充实时结果；可继续使用当前本地口径。</p></div></div>');
    return;
  }
  openModal('实时查询结果 · ' + num(d.rowsCount) + ' 行',
    '<p class="legacy-muted">' + esc(d.note || '') + ' · ' + num(d.elapsedMs) + ' ms</p>' +
    '<pre style="white-space:pre-wrap;font-size:12px;max-height:420px;overflow:auto;background:#fafafa;padding:10px;border-radius:6px;">' +
    esc(JSON.stringify((d.rows || []).slice(0, 20), null, 2)) + '</pre>');
}
function dcAccCol(k, v) { state.dcAcc.cols[k] = !!v; renderPage(); }
function dcAccToggleCols() { state.dcAcc.showCols = !state.dcAcc.showCols; renderPage(); }
function dcAccToggleRow(id) {
  state.dcAcc.expanded[id] = !state.dcAcc.expanded[id];
  const d = window.__dcAccData;
  if (!d) return renderPage();
  const el = $('content');
  const scroll = window.scrollY;
  // 局部重绘表格，避免整页闪烁
  const panelEl = el.querySelectorAll('.panel')[el.querySelectorAll('.panel').length - 1];
  if (panelEl) {
    const bodyEl = panelEl.querySelector('.panel-body');
    if (bodyEl) bodyEl.innerHTML = dcAccTable(d, window.__dcAccHeaders, state.dcAcc.cols);
  }
  window.scrollTo(0, scroll);
}
function dcAccExport() {
  const d = window.__dcAccData;
  const headers = window.__dcAccHeaders;
  if (!d || !headers) return;
  const cols = headers.map(h => ({
    label: h.label === 'name' ? '维度值' : h.label,
    csv: r => {
      if (h.key === 'share') return (Number(r.share || 0) * 100).toFixed(2) + '%';
      if (h.key === 'roi') return r.roi === null ? '' : r.roi;
      if (h.key === 'cpc') return r.cpc === null ? '' : r.cpc;
      return h.render && h.key === 'name' ? r.name : r[h.key];
    }
  }));
  downloadCsv('dc-account-' + d.dim + '-' + d.start + '_' + d.end + '.csv', cols, d.rows || []);
}

function effectSetDim(dim) { state.dcEff.dim = dim; renderPage(); }

async function renderEffect(seq) {
  const dim = state.dcEff.dim;
  const url = '/api/legacy/dc/effect?dim=' + encodeURIComponent(dim) +
    '&start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end) +
    (state.dcEff.all ? '&all=1' : '');
  let d;
  try { d = await api(url); }
  catch (e) {
    if (seq === state.seq) $('content').innerHTML = pageHead('效果报表', '商品 / 搜索词 / 品类 / 品牌 / 地域', '<span class="legacy-chip">只读</span>') + dcTabs('dc-effect') + errorBox('效果报表加载失败', e);
    return;
  }
  if (seq !== state.seq) return;
  const t = d.totals || {};
  const dimTabs = '<div class="jd-tabs mb-16">' + (d.dims || []).map(x =>
    '<div class="jd-tab ' + (dim === x.key ? 'active' : '') + '" onclick="effectSetDim(\'' + x.key + '\')">' + esc(x.label) + '</div>').join('') + '</div>';
  let html = pageHead('效果报表', '商品 / 搜索词 / 品类 / 品牌 / 地域 · ' + d.start + ' ~ ' + d.end + '（' + d.days + ' 天）', '<span class="legacy-chip">只读</span>');
  html += dcTabs('dc-effect') + dimTabs + dateToolbar(state.dc.start, state.dc.end, 'dc');
  html += '<div class="stat-row cols-4">' +
    statCard('区间消耗', money(t.cost), '') +
    statCard('GMV', money(t.gmv), '') +
    statCard('ROI', roiText(t.roi), '') +
    statCard('返回行数', num(d.returnedRows) + ' / ' + num(d.totalRows), d.topLimit ? '默认 TOP' + d.topLimit : '全量') +
    '</div>';
  if (d.emptyReason) {
    html += emptyBox('该维度暂无可展示数据（空态）', esc(d.emptyReason));
  } else {
    const ec = state.dcEff.cols;
    const headers = [
      { key: 'id', label: dim === 'product' ? 'SKU ID' : '维度值', render: r => esc(r.id) },
      { key: 'name', label: dim === 'product' ? '商品名' : '名称' }
    ];
    if (ec.extra) headers.push({ key: 'extra', label: dim === 'product' ? '品类' : dim === 'brand' ? 'SKU 数' : '备注', render: r => esc(r.extra) });
    headers.push({ key: 'cost', label: '消耗', num: true, render: r => money(r.cost) });
    if (ec.share) headers.push({ key: 'share', label: '占比', num: true, render: r => pct(r.share) });
    if (ec.roi) headers.push({ key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) });
    if (ec.cpc) headers.push({ key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) });
    if (ec.clicks) headers.push({ key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) });
    if (ec.impressions) headers.push({ key: 'impressions', label: '曝光', num: true, render: r => num(r.impressions) });
    if (ec.orders) headers.push({ key: 'orders', label: '订单', num: true, render: r => num(r.orders) });
    if (ec.gmv) headers.push({ key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) });
    headers.push({ key: 'ops', label: '分日', render: r => '<button class="btn btn-default btn-xs" onclick="effectDaily(\'' + esc(r.id) + '\')">查看</button>' });
    html += '<div class="legacy-toolbar">' +
      (dim === 'product' ? '<button class="btn btn-default btn-sm" onclick="effectAll()">' + (state.dcEff.all ? '只看 TOP500' : '加载全量（' + num(d.totalRows) + '）') + '</button>' +
        '<a class="btn btn-default btn-sm" href="/api/legacy/dc/effect?dim=' + encodeURIComponent(dim) + '&all=1&format=csv&start=' + encodeURIComponent(d.start) + '&end=' + encodeURIComponent(d.end) + '">全量导出 CSV</a>' : '') +
      '<button class="btn btn-default btn-sm" onclick="effectToggleCols()">列设置</button>' +
      '<button class="btn btn-default btn-sm" onclick="effectExport()">导出当前行 CSV</button>' +
      '</div>';
    if (state.dcEff.showCols) {
      html += '<div class="panel" style="margin-bottom:12px;"><div class="panel-body">' +
        [['extra', '备注'], ['share', '占比'], ['roi', 'ROI'], ['cpc', 'CPC'], ['clicks', '点击'], ['impressions', '曝光'], ['orders', '订单'], ['gmv', 'GMV']]
          .map(([k, l]) => '<label style="margin-right:14px;font-size:13px;"><input type="checkbox" ' + (ec[k] ? 'checked' : '') +
            ' onchange="effectCol(\'' + k + '\',this.checked)"> ' + l + '</label>').join('') +
        '<span class="legacy-muted">表头与导出按当前列设置。</span></div></div>';
    }
    html += panel('📈 ' + (d.dims.find(x => x.key === dim) || {}).label + (state.dcEff.all ? '（全量）' : ' TOP500'),
      table(headers, d.rows || [], { emptyTitle: '暂无数据' }));
    window.__effectData = { d, headers };
  }
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.note || '') + '</p>';
  $('content').innerHTML = html;
}

function effectAll() { state.dcEff.all = !state.dcEff.all; renderPage(); }
function effectToggleCols() { state.dcEff.showCols = !state.dcEff.showCols; renderPage(); }
function effectCol(k, v) { state.dcEff.cols[k] = !!v; renderPage(); }
async function effectDaily(id) {
  openModal('分日分析 · ' + id, '<div class="legacy-loading">加载中…</div>');
  let d;
  try {
    d = await api('/api/legacy/effect/daily?dim=' + encodeURIComponent(state.dcEff.dim) +
      '&id=' + encodeURIComponent(id) + '&start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end));
  } catch (e) { openModal('分日加载失败', esc(e.message)); return; }
  openModal('分日分析 · ' + esc(id),
    table([
      { key: 'date', label: '日期' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
      { key: 'impressions', label: '曝光', num: true, render: r => num(r.impressions) },
      { key: 'orders', label: '订单', num: true, render: r => num(r.orders) },
      { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) }
    ], d.rows || [], { emptyTitle: '区间内没有日数据' }) +
    '<p class="legacy-muted">' + esc(d.note || '') + '</p>');
}
function effectExport() {
  const pack = window.__effectData;
  if (!pack) return;
  const { d, headers } = pack;
  downloadCsv('dc-effect-' + d.dim + '-' + d.start + '_' + d.end + '.csv', headers, d.rows || []);
}


function orderSearch(v) { state.orders.search = v; state.orders.page = 1; renderPage(); }
function orderPage(p) { state.orders.page = p; renderPage(); }

async function renderOrders(seq) {
  const url = '/api/legacy/orders?start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end) +
    '&page=' + state.orders.page + '&pageSize=' + state.orders.pageSize + '&search=' + encodeURIComponent(state.orders.search);
  let d;
  try { d = await api(url); }
  catch (e) {
    if (seq === state.seq) {
      $('content').innerHTML = pageHead('订单明细报表', 'order.query 原始订单行 + SKU 维度聚合（两个口径不相加）', '<span class="legacy-chip">只读</span>') +
        dcTabs('dc-order') + errorBox('订单明细加载失败', e);
    }
    return;
  }
  if (seq !== state.seq) return;
  let html = pageHead('订单明细报表', 'order.query 原始订单行 + SKU 维度聚合（两个口径不相加）', '<span class="legacy-chip">只读</span>');
  html += dcTabs('dc-order') + dateToolbar(state.dc.start, state.dc.end, 'dc');
  const cv = d.coverage || {};
  html += '<div class="panel" style="border-left:4px solid #b45309;margin-bottom:12px;"><div class="panel-body" style="font-size:13px;line-height:1.9;">' +
    '<b>三个订单口径（不可相加）</b><br>' +
    '① 渠道事实订单：<b>' + num(cv.factsOrders) + '</b> 单 / GMV ' + money(cv.factsGmv) + '（当前 SKU 聚合与账户报表默认口径）<br>' +
    '② 订单明细去重：<b>' + num(cv.detailOrders) + '</b> 单 / GMV ' + money(cv.detailGmv) + '（覆盖 ' + pct((cv.rate || 0) / 100, 1) + '，当前订单明细表使用）<br>' +
    '③ 有效订单（已完成/已付款）：<b>' + num(cv.validOrders) + '</b> 单（账户报表转化重算使用）<br>' +
    '<span style="color:var(--jd-red);">差异原因：' + esc(cv.reason || '') + '</span><br>' +
    '<span class="legacy-muted">计划/单元/关键词维度因订单明细缺少 campaign_id / adgroup_id / keyword_name，重算标记 unsupported，不用 0 覆盖事实订单。</span>' +
    '</div></div>';
  const od = d.orderDetail || { rows: [], stats: {} };
  html += '<div class="stat-row cols-4">' +
    statCard('订单行', num(od.stats.rows), '订单号 + SKU', 'var(--jd-red)') +
    statCard('订单数', num(od.stats.orders), '去重订单号') +
    statCard('订单金额', money(od.stats.amount), 'skuMoney 合计') +
    statCard('覆盖 SKU', num(od.stats.skus), od.stats.start ? od.stats.start.slice(0, 10) + ' ~ ' + od.stats.end.slice(0, 10) : '') +
    '</div>';
  if (od.rows.length) {
    html += panel('🧾 订单明细（固定展示最近 ' + od.rows.length + ' 条，不参与下方分页）', table([
      { key: 'orderId', label: '订单号' },
      { key: 'skuId', label: 'SKU' },
      { key: 'skuName', label: '商品' },
      { key: 'orderTime', label: '下单时间' },
      { key: 'status', label: '状态' },
      { key: 'amount', label: '金额', num: true, render: r => money(r.amount) },
      { key: 'source', label: '渠道' }
    ], od.rows, {}));
  } else {
    html += emptyBox('订单明细为空', 'order.query 在该区间没有返回原始订单行（可能是真的没有成交，也可能是未采集）。' +
      '当前页下方仍展示 SKU 维度聚合。');
  }
  html += '<div class="legacy-toolbar"><input class="search-input" placeholder="搜索 SKU ID / 名称 / 品类" value="' + esc(state.orders.search) +
    '" onchange="orderSearch(this.value)" style="width:260px;"><span class="legacy-muted">共 ' + num(d.total) + ' 个 SKU，第 ' + d.page + ' / ' + d.totalPages + ' 页</span></div>';
  html += panel('📦 SKU 维度聚合（分页仅作用于本表）', table([
    { key: 'skuId', label: 'SKU ID' },
    { key: 'skuName', label: 'SKU 名称' },
    { key: 'category', label: '品类' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'impressions', label: '曝光', num: true, render: r => num(r.impressions) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
    { key: 'orders', label: '订单数', num: true, render: r => num(r.orders) },
    { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) }
  ], d.rows || [], { emptyTitle: '没有匹配的 SKU', emptyDesc: '可调整日期或搜索词。' }) +
    '<div class="legacy-pager">' +
    '<button class="btn btn-default btn-sm" ' + (d.page <= 1 ? 'disabled' : '') + ' onclick="orderPage(' + (d.page - 1) + ')">上一页</button>' +
    '<span class="legacy-muted">第 ' + d.page + ' / ' + d.totalPages + ' 页</span>' +
    '<button class="btn btn-default btn-sm" ' + (d.page >= d.totalPages ? 'disabled' : '') + ' onclick="orderPage(' + (d.page + 1) + ')">下一页</button>' +
    '</div>');
  html += '<p class="legacy-muted">' + esc(d.note || '') + '</p>';
  $('content').innerHTML = html;
}

async function renderAccountCenter(seq) {
  const acct = state.acct.account || '';
  let d;
  try { d = await api('/api/legacy/account-summary' + (acct ? '?account=' + encodeURIComponent(acct) : '')); }
  catch (e) { if (seq === state.seq) $('content').innerHTML = pageHead('账户中心', '财务与余额（只读）', '') + errorBox('账户中心加载失败', e); return; }
  if (seq !== state.seq) return;
  const t = d.totals || {};
  const f = d.finance || {};
  const ba = d.balanceAlert || {};
  const cr = d.credentials || {};
  window.__acctBalance = ba;
  const accounts = (d.accounts && d.accounts.rows) || [];
  const fmtFin = row => row.available
    ? '<span style="font-weight:600;">' + money(row.amountYuan) + '</span><div class="legacy-muted" style="font-size:11px;">' +
      num(row.amountCents) + ' 分 · ' + esc(row.method.split('.').pop()) + '</div>'
    : '<span class="legacy-chip gray">blocked</span><div class="legacy-muted" style="font-size:11px;">未采集，不估算</div>';
  let html = pageHead('账户中心', '财务三路对账 · 余额水位 · 多账号与凭证状态（不显示密钥）',
    '<span class="legacy-chip">只读</span><span class="legacy-chip gray">本地预警阈值</span>');
  html += '<div class="legacy-toolbar">' +
    '<label>账号 <select class="search-input" onchange="acctSwitch(this.value)">' +
    accounts.map(a => '<option value="' + esc(a.key) + '"' + (a.key === (acct || d.account.key) ? ' selected' : '') + '>' +
      esc(a.label) + (a.active ? '（默认）' : '') + '</option>').join('') +
    '</select></label>' +
    '<span class="legacy-muted">' + esc((d.accounts && d.accounts.note) || '') + '</span>' +
    '<span style="flex:1"></span><button class="btn btn-default btn-sm" onclick="acctAlertModal()">设置余额预警</button>' +
    '</div>';
  html += '<div class="stat-row cols-4">' +
    statCard('当月累计消耗', money(t.cost), d.start + ' ~ ' + d.end) +
    statCard('广告 GMV', money(t.gmv), '含品专折算') +
    statCard('全站 ROI', roiText(t.roi), 'GMV / 消耗') +
    statCard('CPC', cpcText(t.cpc), '点击成本') +
    '</div>';
  html += panel('💰 财务三路对账（分 → 元）',
    '<div class="stat-row cols-4" style="margin-bottom:10px;">' +
    '<div class="stat-card"><div class="s-label">现金</div><div class="s-value">' + fmtFin(f.cash || {}) + '</div></div>' +
    '<div class="stat-card"><div class="s-label">红包</div><div class="s-value">' + fmtFin(f.redPacket || {}) + '</div></div>' +
    '<div class="stat-card"><div class="s-label">返佣</div><div class="s-value">' + fmtFin(f.rebate || {}) + '</div></div>' +
    '<div class="stat-card"><div class="s-label">冻结</div><div class="s-value">' + fmtFin(f.frozen || {}) + '</div></div>' +
    '</div>' +
    table([
      { key: 'label', label: '科目' },
      { key: 'method', label: '接口' },
      { key: 'amountCents', label: '原始（分）', num: true, render: r => r.amountCents == null ? '—' : num(r.amountCents) },
      { key: 'amountYuan', label: '折算（元）', num: true, render: r => r.amountYuan == null ? '—' : money(r.amountYuan) },
      { key: 'status', label: '状态', render: r => r.available ? '<span style="color:#15803d;">已采集</span>' : '<span style="color:var(--jd-red);">blocked</span>' },
      { key: 'reason', label: '原因' }
    ], [f.cash, f.redPacket, f.rebate, f.frozen].filter(Boolean).map(r => Object.assign({ status: r.available ? 'ok' : 'blocked' }, r)), {
      emptyTitle: '财务科目为空'
    }) +
    (f.reason ? '<p class="legacy-muted" style="margin-top:8px;">' + esc(f.reason) + '</p>' : '') +
    (f.available ? '' :
      '<div style="margin-top:12px;padding:12px;border:1px dashed #e5c07b;border-radius:8px;background:#fffbeb;">' +
      '<div style="font-weight:600;margin-bottom:6px;">财务接口未授权 / 未采集 · 申请路径（scope：' + esc(f.scope || 'financeopenapi.*') + '）</div>' +
      '<ol style="margin:8px 0 8px 20px;line-height:1.9;">' + (f.applySteps || []).map(x => '<li>' + esc(x) + '</li>').join('') + '</ol>' +
      '<p class="legacy-muted">验证调用：POST /api/call，method = ' + esc((f.verifyCall && f.verifyCall.method) || '') +
      '（只读白名单，不落库）' +
      '<button class="btn btn-default btn-sm" style="margin-left:8px;" onclick="navigate(\'api\')">去 API 调试页验证</button></p>' +
      '</div>') +
    '<p class="legacy-muted">口径：接口金额以「分」返回，页面统一 ÷100 显示；三路合计为现金 + 红包 + 返佣，不含冻结。</p>');
  html += '<div class="legacy-split" style="margin-top:16px;">' +
    panel('🌊 余额水位与预警',
      '<div class="stat-row cols-3">' +
      statCard('总余额', ba.totalYuan == null ? 'blocked' : money(ba.totalYuan), ba.reason || '快照合计') +
      statCard('预警阈值', money(ba.lowBalance), ba.enabled ? '已启用（本地）' : '已停用（本地）') +
      statCard('水位', ba.waterLevel == null ? '—' : ba.waterLevel.toFixed(2) + '×', ba.status) +
      '</div>' +
      '<p class="legacy-muted">' + esc(ba.status) + ' · 阈值来源：' + (ba.thresholdSource === 'local' ? '本地配置' : '默认') +
      (ba.updatedAt ? ' · 更新于 ' + esc(ba.updatedAt) : '') + '</p>' +
      (ba.totalYuan == null ? emptyBox('余额未采集', esc(ba.reason || '')) : '')) +
    panel('🧾 凭证状态（不显示密钥）',
      table([{ key: 'k', label: '项目' }, { key: 'v', label: '状态' }], [
        { k: '整体', v: cr.configured ? '已配置' : '未配置' },
        { k: 'appKey', v: cr.appKey ? '已注入' : '未注入' },
        { k: 'appSecret', v: cr.appSecret ? '已注入' : '未注入' },
        { k: 'accessToken', v: cr.accessToken ? '已注入' : '未注入' },
        { k: '来源', v: cr.source || 'none' }
      ]) + '<p class="legacy-muted">' + esc(cr.note || '') + '</p>') +
    '</div>';
  html += '<div class="legacy-split" style="margin-top:16px;">' +
    panel('👥 子账号发现',
      '<p style="font-size:13px;">' + esc((d.subaccounts && d.subaccounts.reason) || '') + '</p>' +
      table([{ key: 'desc', label: '接口用途' }, { key: 'method', label: '方法' }],
        ((d.subaccounts && d.subaccounts.methods) || []).map(m => ({ method: m, desc: m.split('.').pop() })),
        { emptyTitle: '没有登记子账号接口' }) +
      '<p class="legacy-muted">本地已配置账号（不是京东子账号）：' + accounts.map(a => esc(a.label)).join('、') + '</p>') +
    panel('📊 账户数据范围', table([
      { key: 'k', label: '项目' }, { key: 'v', label: '值' }
    ], [
      { k: '账户', v: d.account && d.account.label || '—' },
      { k: '数据覆盖', v: d.dataSpan ? d.dataSpan.start + ' ~ ' + d.dataSpan.end : '—' },
      { k: '最新数据日', v: d.latestDate || '—' },
      { k: '报告区间', v: d.start + ' ~ ' + d.end },
      { k: '只读', v: '是（GET/HEAD；/api/call 仅读白名单）' }
    ])) +
    '</div>';
  html += '<p class="legacy-muted" style="margin-top:16px;">' + esc(d.note || '') + '</p>';
  $('content').innerHTML = html;
}

function acctSwitch(k) {
  state.acct.account = k;
  renderPage();
}

function acctAlertModal() {
  const ba = window.__acctBalance || {};
  openModal('余额预警阈值（本地）',
    '<p class="legacy-muted">只存本地，用于余额水位预警；不会写京东，也不影响采集。</p>' +
    '<div class="legacy-toolbar"><label>低余额阈值（元）<input id="acctLow" class="search-input" type="number" min="0" step="1" value="' +
    esc(String(ba.lowBalance == null ? 0 : ba.lowBalance)) + '" style="width:140px;"></label>' +
    '<label><input id="acctAlertOn" type="checkbox" ' + (ba.enabled === false ? '' : 'checked') + '> 启用预警</label></div>' +
    '<div style="margin-top:12px;"><button class="btn btn-primary" onclick="acctAlertSave()">保存阈值</button></div>');
}

async function acctAlertSave() {
  const low = (($('acctLow') || {}).value || '').trim();
  const enabled = !!(($('acctAlertOn') || {}).checked);
  const res = await autoPost('/api/legacy/account-alert', { lowBalance: Number(low), enabled: enabled });
  if (!res.ok) { openModal('保存失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  openModal('已保存', '本地阈值已更新：' + money(res.data.alert.lowBalance) + ' · ' + (res.data.alert.enabled ? '启用' : '停用') +
    '<br><span class="legacy-muted">' + esc(res.data.note || '') + '</span>');
  renderPage();
}

// ===================== 批 2：快车 / 关键词 / DMP / 创意（全部只读） =====================

const KC_TABS = [
  { key: 'skus', label: '投放商品(SKU)' },
  { key: 'units', label: '单元' },
  { key: 'creatives', label: '创意' },
  { key: 'keywords', label: '关键词' },
  { key: 'crowds', label: '人群' },
  { key: 'deliveries', label: '商品定向' },
  { key: 'productCreatives', label: '商品创意明细' }
];

function sortChips(pairs, current, fn) {
  return '<div class="legacy-toolbar" style="gap:8px;">' + pairs.map(p => {
    const on = p[0] === current;
    return '<span class="legacy-chip ' + (on ? '' : 'gray') + '" style="cursor:pointer;" onclick="' + fn + '(\'' + p[0] + '\')">' +
      esc(p[1]) + (on ? ' ↓' : '') + '</span>';
  }).join('') + '</div>';
}

function kpiRow4(d) {
  return '<div class="stat-row cols-4">' +
    statCard('快车消耗', money(d.cost), '含单元/关键词/创意口径', 'var(--jd-red)') +
    statCard('点击', num(d.clicks), '') +
    statCard('ROI', roiText(d.roi), 'GMV / 消耗') +
    statCard('CPC', cpcText(d.cpc), '') +
    '</div>';
}

const KC_TAB_GROUPS = {
  goods: [
    { id: 'kc-goods-jxt', label: '全店智能推广' }, { id: 'kc-goods-keyword', label: '常规-关键词' },
    { id: 'kc-goods-smart', label: '常规-智能化' }, { id: 'kc-goods-crowd', label: '常规-人群' },
    { id: 'kc-goods-shopall', label: '全店推广' }, { id: 'kc-goods-newprod', label: '新品推广' },
    { id: 'kc-goods-newcust', label: '新客转化' }
  ],
  shop: [{ id: 'kc-shop-top', label: '顶部店铺' }, { id: 'kc-shop-belt', label: '腰带店铺' }],
  campaign: [{ id: 'kc-campaign-normal', label: '常规活动' }, { id: 'kc-campaign-theme', label: '主题活动' }],
  content: [{ id: 'kc-content-live', label: '直播引流' }, { id: 'kc-content-video', label: '视频引流' }]
};

const KC_META = {
  'kc-goods-jxt': { title: '商品推广 · 全店智能推广', desc: '京小通旁路取数（官方 API 无独立数据源）。', original: '京小通旁路（非官方 API）' },
  'kc-goods-keyword': { title: '商品推广 · 关键词投放', desc: '精准定向的竞价推广工具，投放站内搜索广告资源。支持成交/加购/自定义投放目标。', original: '搜索快车-商品推广', tips: '选品建议：选有一定曝光和销量的商品；出价建议：新手推荐使用智能出价-成交目标；定向：建议优先使用词包功能。' },
  'kc-goods-smart': { title: '商品推广 · 智能化投放', desc: '单品智能化推广计划，系统智能探索付费流量。', original: '智能投放-爆款推广' },
  'kc-goods-crowd': { title: '商品推广 · 人群投放', desc: '以商品为主体，通过目标人群投放实现精准触达。', original: '推荐广告-商品推广' },
  'kc-goods-shopall': { title: '商品推广 · 全店推广', desc: '全店智能优选 SKU 投放，系统自动选品与出价。', original: '智能投放-全店推广' },
  'kc-goods-newprod': { title: '商品推广 · 新品推广', desc: '帮助新品快速冷启动，缩短成长周期。', original: '智能投放-新品推广' },
  'kc-goods-newcust': { title: '商品推广 · 新客转化', desc: '优化新客获取成本，系统智能获取高价值新客。', original: '智能投放-新客推广' },
  'kc-shop-top': { title: '店铺推广 · 顶部店铺（京选店铺）', desc: '搜索结果页顶部黄金位置，按 CPM 计费。', original: '搜索快车-京选店铺' },
  'kc-shop-belt': { title: '店铺推广 · 腰带店铺', desc: '搜索结果页第 20 位穿插展示。', original: '搜索-腰带店铺' },
  'kc-campaign-normal': { title: '活动推广 · 常规活动', desc: '以自建活动页为主体，按 CPC 计费。', original: '推荐广告-自定义活动' },
  'kc-campaign-theme': { title: '活动推广 · 主题活动', desc: '系统生成智能活动页，智能选品与出价。', original: '推荐广告-主题活动' },
  'kc-content-live': { title: '内容推广 · 直播引流', desc: '为直播间引流，覆盖推荐场域资源位。', original: '内容广告-直播推广' },
  'kc-content-video': { title: '内容推广 · 视频引流', desc: '以视频内容为主体，覆盖推荐场域与逛频道。', original: '内容广告-视频推广' }
};

function kcTabGroup(id) {
  if (id.indexOf('kc-shop') === 0) return 'shop';
  if (id.indexOf('kc-campaign') === 0) return 'campaign';
  if (id.indexOf('kc-content') === 0) return 'content';
  return 'goods';
}

function kcHeaderHtml(id, suffix) {
  const meta = KC_META[id] || { title: pageTitle(id), desc: '', original: '' };
  return '<div class="jzt-page-header"><div class="jzt-page-title">' + esc(meta.title) + '</div>' +
    '<div class="jzt-page-subtitle">' + esc(meta.desc) +
    (meta.original ? '<br><span class="legacy-muted">原产品线：' + esc(meta.original) + (suffix ? ' · ' + esc(suffix) : '') + '</span>' : '') +
    '</div></div><div class="jzt-sub-tabs">' +
    KC_TAB_GROUPS[kcTabGroup(id)].map(t => '<div class="jzt-sub-tab ' + (t.id === id ? 'active' : '') +
      '" onclick="kcSceneClick(\'' + t.id + '\')">' + esc(t.label) + '</div>').join('') + '</div>';
}

function kcKpiHtml(summary, err) {
  const s = summary || {};
  const ctr = s.impressions > 0 ? s.clicks / s.impressions : null;
  const v = (x, f) => err ? '—' : f(x);
  return '<div class="stat-row cols-7">' +
    statCard('💰 累计消耗', v(s.cost, money), '计划口径', null, 'is-core') +
    statCard('📦 GMV', v(s.gmv, money), '订单金额', null, 'is-core') +
    statCard('👆 点击量', v(s.clicks, num), '', null, 'is-core') +
    statCard('📈 投产比(ROI)', v(s.roi, roiText), 'GMV / 消耗', null, 'is-core') +
    statCard('🧾 订单', v(s.orders, num), '') +
    statCard('💸 CPC', v(s.cpc, cpcText), '') +
    statCard('🎯 CTR', (err || ctr === null) ? '—' : pct(ctr), '点击 / 展现') +
    '</div>';
}

/** 快车关键词样板：外壳、标题区、二级 Tab、7 指标、工具栏、计划表均按旧版版式 */
async function renderKcKeywordSample(seq) {
  let d = null;
  let err = '';
  try {
    d = await api('/api/legacy/kc/plans?start=' + state.dc.start + '&end=' + state.dc.end +
      '&sort=' + state.kc.sort + '&order=' + state.kc.order +
      '&status=' + encodeURIComponent(state.kc.status || 'all') +
      '&scene=' + encodeURIComponent(state.kc.scene || 'all') +
      '&page=kc-goods-keyword&search=' + encodeURIComponent(state.kc.search));
  } catch (e) { err = e.message; }
  if (seq !== state.seq) return;

  const s = (d && d.summary) || {};
  const rows = (d && d.rows) || [];
  const ps = d && d.pageScene;
  const meta = KC_META['kc-goods-keyword'];

  let html = kcHeaderHtml('kc-goods-keyword', ps ? '场景过滤：' + ps.label + ' · 匹配 ' + num(ps.matched) + ' / ' + num(ps.totalBefore) : '');
  html += kcKpiHtml(s, err);
  html += '<div class="alert alert-info">💡 ' + esc(meta.tips) + '</div>';

  const statusOpts = [['all', '全部计划状态'], ['valid', '有效'], ['paused', '暂停'], ['budget_over', '预算用完'], ['ended', '已下线']];
  html += '<div class="jzt-toolbar">' +
    '<button class="btn btn-default btn-sm" onclick="navigate(\'dc-effect\')">📊 效果报表</button>' +
    '<button class="btn btn-default btn-sm" onclick="navigate(\'sku\')">🎨 创意管理</button>' +
    '<span class="spacer"></span>' +
    '<select class="search-input" ' + (err ? 'disabled' : '') + ' onchange="kcStatus(this.value)">' +
    statusOpts.map(o => '<option value="' + o[0] + '"' + (state.kc.status === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') +
    '</select>' +
    '<input class="search-input" id="kcSearch" placeholder="搜索计划名称" value="' + esc(state.kc.search) + '" ' + (err ? 'disabled' : '') + '>' +
    '<button class="btn btn-default btn-sm" ' + (err ? 'disabled' : '') + ' onclick="kcSearch()">搜索</button>' +
    '<span class="legacy-muted">共 ' + num(rows.length) + ' 个计划</span></div>';

  if (err) html += errorBox('计划数据未采集', new Error(err));
  const cols = [
    { key: 'name', label: '计划名称', render: r => '<div class="plan-name">' + esc(r.name || ('计划 ' + r.id)) + '</div><div class="plan-sub">ID ' + esc(r.id) + ' · 点击查看详情</div>' },
    { key: 'budget', label: '预算', num: true, render: r => r.budget === null || r.budget === undefined ? '<span class="legacy-muted">未采集</span>' : money(r.budget) },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'impressions', label: '展现', num: true, render: r => num(r.impressions) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
    { key: 'ctr', label: 'CTR', num: true, render: r => r.impressions > 0 ? pct(r.clicks / r.impressions) : '—' },
    { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) },
    { key: 'orders', label: '订单', num: true, render: r => num(r.orders) },
    { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'statusText', label: '状态', render: r => kcStatusChip(r) },
    { key: 'op', label: '操作', render: r => '<button class="btn btn-default btn-sm" onclick="kcOpenPlan(\'' + esc(r.id) + '\')">详情</button>' +
      ' <button class="btn btn-default btn-sm" onclick="kcOpenEffect(\'' + esc(r.id) + '\')">报表</button>' }
  ];
  const emptyTitle = err ? '数据库缺表，待重采' : (ps ? '该场景无数据' : '当前区间没有快车计划数据');
  const emptyDesc = err ? '缺少表 legacy_campaign_struct；执行 npm run collect:legacy 补齐后刷新。本页不使用模拟数据。' : (ps ? (ps.reason || '按场景规则没有匹配计划；不复用其他场景数据。') : '先执行 npm run collect:legacy 采集该区间。');
  if (!err) {
    html += '<div class="panel"><div class="panel-body no-padding">' +
      (rows.length ? table(cols, rows) : emptyTable(cols, emptyTitle, emptyDesc)) + '</div></div>';
  }
  html += '<p class="legacy-muted" style="margin-top:16px;">' + esc(d ? d.note : '只读展示；预算/状态来自 campaign.list.v2 结构表。') + '</p>';
  $('content').innerHTML = html;
}

async function renderKcPage(seq, id) {
  const title = pageTitle(id);
  if (id === 'kc-goods-keyword') return renderKcKeywordSample(seq);
  if (id === 'kc-goods-jxt') {
    $('content').innerHTML = kcHeaderHtml(id) + kcKpiHtml(null, '待接入') +
      emptyBox('京小通本轮待接入',
        '京小通（全店智能推广）在开放平台走 kuaiche.jxcampaign.list / jxgroup.list / kc.jxad.list 等独立接口；' +
        '本账号下这些接口未返回数据，且计划结构与普通快车计划不同，不把它混进快车事实表。<br><br>' +
        '无数据原因：该场景需京小通登录态（非开放平台 appKey）；登录态失效时接口返回错误码 <b>4002</b>，' +
        '需重新获取 token 后再采集。<br><br>' +
        '处理方式：保留入口与空态，等接口权限与字段确认后单独建表。<br><br>' +
        '<b>本期未接入，需单独接入京小通登录态。</b>',
        '<button class="btn btn-default btn-sm" onclick="navigate(\'kc-goods-keyword\')">查看快车计划</button> ' +
        '<button class="btn btn-default btn-sm" onclick="kcJxtFetch()">📥 查看采集状态</button>');
    return;
  }
  $('content').innerHTML = '<div class="legacy-loading">加载中…</div>';
  let d;
  try {
    d = await api('/api/legacy/kc/plans?start=' + state.dc.start + '&end=' + state.dc.end +
      '&sort=' + state.kc.sort + '&order=' + state.kc.order +
      '&status=' + encodeURIComponent(state.kc.status || 'all') +
      '&scene=' + encodeURIComponent(state.kc.scene || 'all') +
      '&page=' + encodeURIComponent(id) +
      '&search=' + encodeURIComponent(state.kc.search));
  } catch (e) {
    if (seq === state.seq) {
      const m = String(e.message || '');
      const miss = m.match(/no such table:\s*([A-Za-z0-9_.]+)/i);
      $('content').innerHTML = kcHeaderHtml(id) + kcKpiHtml(null, true) +
        emptyBox(miss ? '数据库缺表，待重采' : '计划加载失败',
          miss ? '缺少表 <code>' + esc(miss[1]) + '</code>；执行 npm run collect:legacy 补齐后刷新。本页不使用模拟数据。' : esc(m),
          '<button class="btn btn-default btn-sm" onclick="renderPage()">重试</button>');
    }
    return;
  }
  if (seq !== state.seq) return;
  let smart = null;
  if (id === 'kc-goods-smart') {
    try {
      smart = await api('/api/legacy/kc/smart-scenes?start=' + state.dc.start + '&end=' + state.dc.end);
    } catch (e) {
      smart = { error: e.message };
    }
    if (seq !== state.seq) return;
  }
  const rows = (d.rows || []).map(r => Object.assign({}, r, {
    share: d.summary.cost > 0 ? r.cost / d.summary.cost : 0
  }));
  window.__kcRows = rows;
  const rowIds = new Set(rows.map(r => r.id));
  if (!Array.isArray(state.kc.selected)) state.kc.selected = [];
  state.kc.selected = state.kc.selected.filter(x => rowIds.has(x));
  const cov = d.coverage || {};
  const statusOpts = [['all', '全部计划状态'], ['valid', '有效'], ['paused', '暂停'], ['budget_over', '预算用完'], ['ended', '已下线']];
  const ps = d.pageScene;
  let html = kcHeaderHtml(id, ps ? '场景过滤：' + ps.label : '') + kcKpiHtml(d.summary, false);
  if (ps) {
    const ok = rows.length > 0;
    html += '<div class="panel" style="border-left:4px solid ' + (ok ? '#15803d' : 'var(--jd-red)') + ';margin-bottom:12px;">' +
      '<div class="panel-body" style="font-size:13px;line-height:1.9;">' +
      '场景过滤：<b>' + esc(ps.label) + '</b> · 匹配 <b>' + num(ps.matched) + '</b> / ' + num(ps.totalBefore) + ' 个已采集计划' +
      (ps.rule ? '<br><span class="legacy-muted">规则：' + esc(ps.rule) + '</span>' : '') +
      (ps.reason ? '<br><span style="color:var(--jd-red);">' + esc(ps.reason) + '</span>' : '') +
      (!ok ? '<br><button class="btn btn-default btn-sm" style="margin-top:6px;" onclick="navigate(\'dc-account\')">查看账户报表</button>' +
        ' <button class="btn btn-default btn-sm" style="margin-top:6px;" onclick="navigate(\'home\')">返回首页</button>' : '') +
      '</div></div>';
  }
  html += '<div class="legacy-toolbar">' +
    '<label>开始 <input type="date" class="search-input" value="' + esc(state.dc.start) + '" onchange="kcStart(this.value)"></label>' +
    '<label>结束 <input type="date" class="search-input" value="' + esc(state.dc.end) + '" onchange="kcEnd(this.value)"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="kcApply()">查询</button>' +
    '<select class="search-input" onchange="kcStatus(this.value)">' +
    statusOpts.map(o => '<option value="' + o[0] + '"' + (state.kc.status === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') +
    '</select>' +
    '<input class="search-input" id="kcSearch" placeholder="搜索计划名称 / ID" value="' + esc(state.kc.search) + '">' +
    '<button class="btn btn-default btn-sm" onclick="kcSearch()">搜索</button>' +
    '<span class="legacy-muted">共 ' + rows.length + ' 个计划</span></div>';
  const struct = d.struct || {};
  if (!struct.collected) {
    html += '<p class="legacy-muted" style="color:var(--jd-red);margin:8px 0 0;">' + esc(struct.reason || '计划结构未采集') +
      ' 当前状态筛选与场景筛选不会生效。</p>';
  }
  html += sortChips([
    ['budget', '预算'], ['cost', '消耗'], ['impressions', '展现'], ['clicks', '点击'], ['ctr', 'CTR'],
    ['cpc', 'CPC'], ['orders', '订单'], ['gmv', 'GMV'], ['roi', 'ROI']
  ], d.sort, 'kcSort');
  if (smart) html += kcSmartPanels(smart);
  html += panel('🚗 快车计划（' + rows.length + '）', table([
    { key: 'name', label: '计划' },
    { key: 'budget', label: '日预算', num: true, render: r => r.budget === null ? '<span class="legacy-muted">未采集</span>' : money(r.budget) },
    { key: 'statusText', label: '状态', render: r => kcStatusChip(r) },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'share', label: '占比', num: true, render: r => pct(r.share) },
    { key: 'impressions', label: '展现', num: true, render: r => num(r.impressions) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
    { key: 'ctr', label: 'CTR', num: true, render: r => r.impressions > 0 ? pct(r.clicks / r.impressions) : '—' },
    { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) },
    { key: 'orders', label: '订单', num: true, render: r => num(r.orders) },
    { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'actualRoi', label: '实际ROI', num: true, render: r => r.actualRoi === null ? '—' : roiText(r.actualRoi) },
    { key: 'op', label: '操作', render: r => '<button class="btn btn-default btn-sm" onclick="kcOpenPlan(\'' + esc(r.id) + '\')">详情</button>' +
      ' <button class="btn btn-default btn-sm" onclick="kcOpenEffect(\'' + esc(r.id) + '\')">效果</button>' }
  ], rows, {
    emptyTitle: ps ? '该场景无数据' : '当前区间没有快车计划数据',
    emptyDesc: ps
      ? (ps.reason || ('按「' + ps.label + '」规则没有匹配计划；不会复用其他场景数据。'))
      : '先执行 npm run collect:legacy 采集该区间；计划级消耗由单元级事实聚合。'
  }));
  html += '<p class="legacy-muted" style="margin-top:16px;">' + esc(d.note) +
    '<br>采集覆盖：单元 ' + num(cov.adgroupRows) + ' 行 · 关键词 ' + num(cov.keywordRows) + ' 行 · 创意 ' +
    num(cov.creativeRows) + ' 行 · 人群 ' + num(cov.crowdRows) + ' 行 · 商品定向 ' + num(cov.deliveryRows) +
    ' 行 · 最后同步 ' + esc(cov.lastCollected || '—') + '。本页只读展示，不提供写操作。</p>';
  $('content').innerHTML = html;
}

function kcStart(v) { state.dc.start = v; }
function kcEnd(v) { state.dc.end = v; }
function kcApply() { renderPage(); }
function kcStatus(v) { state.kc.status = v || 'all'; renderPage(); }
function kcScene(v) { state.kc.scene = v || 'all'; renderPage(); }
function kcStatusChip(r) {
  if (!r.structCollected) return '<span class="legacy-chip gray">未采集</span>';
  const s = r.status || '';
  if (s === 'running') return '<span class="legacy-chip" style="color:#15803d;border-color:#bbf7d0;background:#f0fdf4;">有效</span>';
  if (s === 'paused') return '<span class="legacy-chip" style="color:#b45309;border-color:#fde68a;background:#fffbeb;">暂停</span>';
  if (s === 'budget_over') return '<span class="legacy-chip" style="color:#b91c1c;border-color:#fecaca;background:#fef2f2;">预算用完</span>';
  if (s === 'ended' || s === 'offline') return '<span class="legacy-chip gray">已下线</span>';
  return '<span class="legacy-chip gray">' + esc(r.statusText || s || '未标注') + '</span>';
}
function kcSort(f) {
  if (state.kc.sort === f) state.kc.order = state.kc.order === 'desc' ? 'asc' : 'desc';
  else { state.kc.sort = f; state.kc.order = 'desc'; }
  renderPage();
}
function kcSearch() {
  const el = $('kcSearch');
  state.kc.search = el ? el.value.trim() : '';
  renderPage();
}

function kcBulkBar(rows) {
  const sel = state.kc.selected || [];
  const all = rows.length > 0 && rows.every(r => sel.includes(r.id));
  return '<div class="legacy-toolbar" style="background:#fafafa;border:1px solid var(--border);border-radius:8px;padding:8px;margin:8px 0;">' +
    '<label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" ' + (all ? 'checked' : '') + ' onchange="kcSelectAll(this.checked)"> 全选</label>' +
    '<span class="legacy-muted">已选 <b>' + sel.length + '</b> / ' + rows.length + '</span>' +
    '<button class="btn btn-default btn-sm" onclick="kcBulk(\'budget\')">批量改日预算</button>' +
    '<button class="btn btn-default btn-sm" onclick="kcBulk(\'bid\')">批量改出价</button>' +
    '<button class="btn btn-default btn-sm" onclick="kcBulk(\'schedule\')">批量改时段</button>' +
    '<button class="btn btn-default btn-sm" onclick="kcBulk(\'premium\')">批量改溢价</button>' +
    '<button class="btn btn-default btn-sm" onclick="kcBulk(\'pause\')">批量暂停</button>' +
    '<button class="btn btn-default btn-sm" onclick="kcBulk(\'enable\')">批量启用</button>' +
    '<button class="btn btn-default btn-sm" onclick="kcBulkExport()">下载 CSV</button>' +
    '<span class="legacy-chip gray">预演 only · 写回默认关</span></div>';
}

function kcToggleSelect(id, checked) {
  const sel = state.kc.selected || [];
  const i = sel.indexOf(id);
  if (checked && i < 0) sel.push(id);
  if (!checked && i >= 0) sel.splice(i, 1);
  state.kc.selected = sel;
  renderPage();
}

function kcSelectAll(checked) {
  const rows = window.__kcRows || [];
  state.kc.selected = checked ? rows.map(r => r.id) : [];
  renderPage();
}

function kcBulk(action) {
  const sel = state.kc.selected || [];
  if (!sel.length) {
    openModal('批量操作', '<div class="empty-hint legacy-empty"><h3>请先勾选计划</h3><p>批量条只对勾选的计划生效；勾选后按钮仍然可用，点击会给出预演 diff。</p></div>');
    return;
  }
  if (action === 'budget' || action === 'bid') {
    const isBudget = action === 'budget';
    openModal((isBudget ? '批量改日预算' : '批量改出价') + ' · 预演',
      '<div style="font-size:12px;color:var(--text-secondary);line-height:1.9;margin-bottom:10px">已选 ' + sel.length + ' 个计划：' + esc(sel.join(', ')) + '</div>' +
      '<label style="display:block;margin-bottom:12px">' + (isBudget ? '目标日预算' : '目标出价') +
      ' <input id="kcBulkValue" class="search-input" type="number" step="0.01" min="' + (isBudget ? '1' : '0.01') +
      '" max="' + (isBudget ? '5000000' : '100') + '" value="' + (isBudget ? '500' : '1.00') + '" style="width:160px"></label>' +
      '<button class="btn btn-primary btn-sm" onclick="kcBulkPreview(\'' + action + '\')">生成预演 diff</button> ' +
      '<button class="btn btn-default btn-sm" onclick="closeModal()">取消</button>' +
      '<div id="kcBulkResult" style="margin-top:12px;"></div>' +
      '<p class="legacy-muted" style="margin-top:10px">预演不会调用京东写接口；真实写入只走 /api/write/guarded，需 L1+L2 开关、L3 dryRun:false、L4 一次性 token。</p>');
    return;
  }
  kcBulkPreview(action);
}

async function kcBulkPreview(action) {
  const sel = state.kc.selected || [];
  const input = $('kcBulkValue');
  const value = input ? input.value : '';
  const box = $('kcBulkResult');
  let d;
  try {
    d = await api('/api/legacy/kc/bulk-preview?action=' + encodeURIComponent(action) +
      '&planIds=' + encodeURIComponent(sel.join(',')) +
      '&value=' + encodeURIComponent(value) +
      '&start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end));
  } catch (e) {
    if (box) box.innerHTML = '<div style="color:var(--jd-red);">预演失败：' + esc(e.message) + '</div>';
    else openModal('预演失败', '<div class="empty-hint">' + esc(e.message) + '</div>');
    return;
  }
  if (box) {
    box.innerHTML = kcBulkPreviewHtml(d);
    return;
  }
  renderKcBulkPreview(d);
}

function kcBulkPreviewHtml(d) {
  const w = d.write || {};
  const rows = d.rows || [];
  let html = '<div class="legacy-toolbar" style="gap:8px;">' +
    '<span class="legacy-chip">' + esc(d.actionLabel || d.action) + '</span>' +
    '<span class="legacy-chip gray">只读预演</span>' +
    (d.blocked
      ? '<span class="legacy-chip" style="color:#b91c1c;">blocked</span>'
      : '<span class="legacy-chip">可预演 ' + num(d.applied) + ' 条' + (d.skipped ? ' · 跳过 ' + num(d.skipped) + ' 条' : '') + '</span>') +
    '</div>';
  if (d.blocked) {
    html += '<div style="border:1px solid #fecaca;background:#fef2f2;border-radius:8px;padding:10px;margin-top:8px;color:#b91c1c;">' + esc(d.reason) + '</div>';
  } else if (!rows.length) {
    html += '<p class="legacy-muted" style="margin-top:8px;">没有可预演的条目：' + esc(d.note || '') + '</p>';
  } else {
    html += '<div style="margin-top:8px;">' + table([
      { key: 'planName', label: '计划' },
      { key: 'object', label: '对象', render: r => r.object ? esc(r.object) : '—' },
      { key: 'from', label: '当前', render: r => r.from === null ? '<span class="legacy-muted">未采集</span>' : esc(r.from) },
      { key: 'to', label: '目标', render: r => esc(r.to) },
      { key: 'delta', label: '变化', render: r => r.delta === null ? '—' : (r.delta > 0 ? '+' : '') + r.delta + (r.deltaPct === null ? '' : '（' + r.deltaPct + '%）') },
      { key: 'writable', label: '可写', render: r => r.writable ? '<span class="legacy-chip">是</span>' : '<span class="legacy-chip gray">否 · ' + esc(r.reason || '') + '</span>' }
    ], rows) + '</div>';
  }
  const disabled = !w.enabled;
  html += '<div style="border:1px solid var(--border);border-radius:8px;padding:10px;margin-top:10px;line-height:1.9;">' +
    '<div><b>写回状态</b>：' + (disabled
      ? '<span style="color:#b45309;">写回未启用</span>（' + esc(w.message || 'L1 全局写开关关闭（JZT_WRITE_ENABLED=0）') + '）'
      : '<span style="color:#15803d;">四层开关已开</span>') + '</div>' +
    '<div class="legacy-muted">L1 全局 ' + (w.layers && w.layers[0] && w.layers[0].enabled ? '开' : '关') +
    ' · L2 能力 ' + (w.capabilityEnabled ? '部分开' : '全关') + ' · L3 dryRun 默认开 · L4 一次性 token</div>' +
    '<div class="legacy-muted">真实写入只走 POST /api/write/guarded；本预演未调用京东接口、未写库。</div>' +
    '</div>' +
    '<p class="legacy-muted" style="margin-top:8px;">' + esc(d.note || '') + '</p>';
  return html;
}

function renderKcBulkPreview(d) {
  openModal('批量预演 · ' + (d.actionLabel || d.action), kcBulkPreviewHtml(d));
}

async function kcQuickPause(id, action) {
  try {
    const d = await api('/api/legacy/kc/bulk-preview?action=' + encodeURIComponent(action) +
      '&planIds=' + encodeURIComponent(id) +
      '&start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end));
    renderKcBulkPreview(d);
  } catch (e) {
    openModal('启停预演失败', '<div class="empty-hint">' + esc(e.message) + '</div>');
  }
}

function kcBulkExport() {
  const all = window.__kcRows || [];
  const sel = state.kc.selected || [];
  const rows = sel.length ? all.filter(r => sel.includes(r.id)) : all;
  downloadCsv('kc-plans-' + state.dc.start + '_' + state.dc.end + '.csv', [
    { key: 'name', label: '计划' },
    { key: 'id', label: '计划ID' },
    { key: 'budget', label: '日预算', csv: r => r.budget === null ? '' : r.budget },
    { key: 'statusText', label: '状态', csv: r => r.statusText || '未采集' },
    { key: 'cost', label: '消耗' },
    { key: 'impressions', label: '展现' },
    { key: 'clicks', label: '点击' },
    { key: 'ctr', label: 'CTR', csv: r => r.impressions > 0 ? (r.clicks / r.impressions * 100).toFixed(2) + '%' : '' },
    { key: 'cpc', label: 'CPC', csv: r => r.cpc === null ? '' : r.cpc },
    { key: 'orders', label: '订单' },
    { key: 'gmv', label: 'GMV' },
    { key: 'roi', label: 'ROI', csv: r => r.roi === null ? '' : r.roi },
    { key: 'actualRoi', label: '实际ROI', csv: r => r.actualRoi === null ? '' : r.actualRoi }
  ], rows);
}

// ===================== 批 1d：新建预演 / 智能化场景 / 京小通旁路 =====================

function kcSmartPanels(sc) {
  if (sc.error) return panel('🧠 智能化场景（5 个子 Tab）', '<p class="legacy-muted" style="color:var(--jd-red);">场景加载失败：' + esc(sc.error) + '</p>');
  const active = state.kc.smartScene || 'all';
  const scenes = sc.scenes || [];
  const tabs = scenes.map(s => '<div class="jd-tab ' + (active === s.key ? 'active' : '') +
    '" onclick="kcSmartScene(\'' + s.key + '\')">' + esc(s.label) + '</div>').join('');
  const cur = scenes.find(s => s.key === active) || scenes[0] || null;
  let body;
  if (!cur) body = '<p class="legacy-muted">没有场景数据。</p>';
  else if (cur.collected) {
    body = '<div class="stat-row cols-4">' +
      statCard('场景消耗', money(cur.cost), cur.label + ' · 智能投放汇总', 'var(--jd-red)') +
      statCard('ROI', roiText(cur.roi), '') +
      statCard('点击', num(cur.clicks), '') +
      statCard('订单', num(cur.orders), '') +
      '</div>';
  } else {
    body = '<p class="legacy-muted" style="color:var(--jd-red);">' + esc(cur.note || '该场景未采集') + '</p>';
  }
  return panel('🧠 智能化场景（5 个子 Tab）',
    '<div class="jd-tabs">' + tabs + '</div>' + body +
    '<p class="legacy-muted" style="margin-top:8px;">' + esc(sc.reason || '') + '</p>');
}

function kcSmartScene(key) {
  state.kc.smartScene = key;
  renderPage();
}

async function kcJxtFetch() {
  try {
    const d = await api('/api/legacy/kc/jxt-preview');
    openModal('京小通 · 拉取数据',
      '<div class="legacy-toolbar" style="gap:8px;">' +
      '<span class="legacy-chip">' + esc(d.label) + '</span>' +
      '<span class="legacy-chip ' + (d.collected ? '' : 'gray') + '">' + (d.collected ? '已采集' : 'collected:false') + '</span>' +
      '</div>' +
      '<div style="border:1px solid #fde68a;background:#fffbeb;border-radius:8px;padding:10px;margin-top:8px;line-height:1.9;">' +
      '<div><b>未采集原因</b>：' + esc(d.reason) + '</div>' +
      '<div class="legacy-muted" style="margin-top:6px;">待验证接口：' + (d.endpoints || []).map(esc).join(' · ') + '</div>' +
      '<div class="legacy-muted" style="margin-top:6px;">' + esc(d.next) + '</div>' +
      '</div>' +
      '<p class="legacy-muted" style="margin-top:8px;">本接口只返回采集状态，不返回任何计划/消耗数字，避免造数。</p>');
  } catch (e) {
    openModal('京小通 · 拉取失败', '<div class="empty-hint">' + esc(e.message) + '</div>');
  }
}

function kcOpenCreatePlan() {
  openModal('新建快车推广计划 · 预演',
    '<div style="font-size:12px;color:var(--text-secondary);line-height:1.8;margin-bottom:10px;">' +
    '创建类写接口（campaign.add.v2）未纳入 write_guard 白名单，提交只会得到 payload 预演与 blocked 说明，不会写京东。</div>' +
    '<label style="display:block;margin-bottom:8px">营销场景 <input id="kcNewScene" class="search-input" value="商品-智能化" style="width:220px"></label>' +
    '<label style="display:block;margin-bottom:8px">计划名称 <input id="kcNewName" class="search-input" placeholder="例如：冬季羽绒服主推" style="width:280px"></label>' +
    '<label style="display:block;margin-bottom:8px">日预算 <input id="kcNewBudget" class="search-input" type="number" min="1" step="0.01" value="500" style="width:160px"></label>' +
    '<label style="display:block;margin-bottom:12px">出价 <input id="kcNewBid" class="search-input" type="number" min="0.01" step="0.01" value="1.00" style="width:160px"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="kcCreatePreview(\'plan\')">生成预演 payload</button> ' +
    '<button class="btn btn-default btn-sm" onclick="closeModal()">取消</button>' +
    '<div id="kcCreateResult" style="margin-top:12px;"></div>');
}

function kcOpenCreateUnit() {
  const p = state.plan;
  const c = p && p.data && p.data.campaign;
  if (!c) return;
  openModal('新建单元 · 预演 · ' + c.name,
    '<div style="font-size:12px;color:var(--text-secondary);line-height:1.8;margin-bottom:10px;">' +
    '所属计划：' + esc(c.name) + '（ID ' + esc(c.id) + '）<br>创建类写接口（productgroup.add.v2）未纳入 write_guard 白名单，提交只做预演。</div>' +
    '<label style="display:block;margin-bottom:8px">单元名称 <input id="kcNewName" class="search-input" placeholder="例如：羽绒服-精准词" style="width:280px"></label>' +
    '<label style="display:block;margin-bottom:12px">出价 <input id="kcNewBid" class="search-input" type="number" min="0.01" step="0.01" value="1.00" style="width:160px"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="kcCreatePreview(\'unit\')">生成预演 payload</button> ' +
    '<button class="btn btn-default btn-sm" onclick="closeModal()">取消</button>' +
    '<div id="kcCreateResult" style="margin-top:12px;"></div>');
}

async function kcCreatePreview(type) {
  const nameEl = $('kcNewName');
  const bidEl = $('kcNewBid');
  const budgetEl = $('kcNewBudget');
  const sceneEl = $('kcNewScene');
  const box = $('kcCreateResult');
  const id = state.plan && state.plan.id ? state.plan.id : '';
  const url = '/api/legacy/kc/create-preview?type=' + encodeURIComponent(type) +
    '&name=' + encodeURIComponent(nameEl ? nameEl.value : '') +
    '&adGroupName=' + encodeURIComponent(nameEl ? nameEl.value : '') +
    '&bid=' + encodeURIComponent(bidEl ? bidEl.value : '') +
    '&budget=' + encodeURIComponent(budgetEl ? budgetEl.value : '') +
    '&scene=' + encodeURIComponent(sceneEl ? sceneEl.value : '') +
    '&campaignId=' + encodeURIComponent(type === 'unit' ? id : '');
  let d;
  try {
    d = await api(url);
  } catch (e) {
    if (box) box.innerHTML = '<div style="color:var(--jd-red);">预演失败：' + esc(e.message) + '</div>';
    return;
  }
  if (box) box.innerHTML = kcCreateHtml(d);
}

function kcCreateHtml(d) {
  const problems = d.problems || [];
  return '<div class="legacy-toolbar" style="gap:8px;">' +
    '<span class="legacy-chip">' + esc(d.typeLabel) + '</span>' +
    (d.valid ? '<span class="legacy-chip" style="color:#15803d;">参数校验通过</span>' : '<span class="legacy-chip" style="color:#b91c1c;">参数未通过</span>') +
    '<span class="legacy-chip" style="color:#b45309;">blocked</span></div>' +
    (problems.length ? '<ul class="legacy-muted" style="margin:8px 0 0 18px;">' + problems.map(p => '<li>' + esc(p) + '</li>').join('') + '</ul>' : '') +
    '<pre style="background:#f7f7f7;border:1px solid var(--border);border-radius:8px;padding:10px;margin-top:8px;overflow:auto;font-size:11.5px;line-height:1.6;">' +
    esc(JSON.stringify(d.payload, null, 2)) + '</pre>' +
    '<div style="border:1px solid #fde68a;background:#fffbeb;border-radius:8px;padding:10px;margin-top:8px;line-height:1.9;">' +
    '<div><b>写回状态：blocked</b>：' + esc(d.submit.reason) + '</div>' +
    '<div class="legacy-muted" style="margin-top:6px;">' + esc(d.submit.next) + '</div>' +
    '</div>' +
    '<p class="legacy-muted" style="margin-top:8px;">' + esc(d.note) + '</p>';
}

async function kcOpenPlan(id) {
  state.plan = { id: id, tab: 'skus', sortKey: 'cost', order: 'desc', data: null };
  await kcLoadPlan();
}

async function kcLoadPlan() {
  const p = state.plan;
  if (!p || !p.id) return;
  try {
    p.data = await api('/api/legacy/kc/plan?id=' + encodeURIComponent(p.id) +
      '&start=' + state.dc.start + '&end=' + state.dc.end +
      '&sortKey=' + p.sortKey + '&order=' + p.order);
  } catch (e) {
    openModal('计划详情', '<div class="empty-hint legacy-empty"><h3>加载失败</h3><p>' + esc(e.message) + '</p></div>');
    return;
  }
  renderPlanModal();
}

function kcDetailSort(f) {
  const p = state.plan;
  if (!p) return;
  if (p.sortKey === f) p.order = p.order === 'desc' ? 'asc' : 'desc';
  else { p.sortKey = f; p.order = 'desc'; }
  kcLoadPlan();
}

function planTabTable(tab, d) {
  if (tab === 'skus') {
    return table([
      { key: 'name', label: '投放商品' },
      { key: 'skuId', label: 'SKU' },
      { key: 'category', label: '三级类目' },
      { key: 'brand', label: '品牌' },
      { key: 'targets', label: '定向数', num: true, render: r => num(r.targets) },
      { key: 'creatives', label: '关联创意', num: true, render: r => num(r.creatives) },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
    ], d.skus, { emptyTitle: '该计划没有投放商品数据', emptyDesc: '商品维度由 skuDelivery.query 的触发 SKU 聚合；无商品定向的计划为空。' });
  }
  if (tab === 'units') {
    return table([
      { key: 'name', label: '单元' },
      { key: 'id', label: '单元 ID' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
    ], d.units, { emptyTitle: '该计划没有单元数据' });
  }
  if (tab === 'creatives') {
    return table([
      { key: 'name', label: '创意' },
      { key: 'adgroupName', label: '所属单元' },
      { key: 'id', label: '创意 ID' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
    ], d.creatives, { emptyTitle: '该计划没有创意数据' });
  }
  if (tab === 'keywords') {
    return table([
      { key: 'name', label: '关键词' },
      { key: 'keywordId', label: 'keywordId', render: r => r.keywordId ? esc(r.keywordId) : '<span style="color:#b45309;">未采集</span>' },
      { key: 'matchLabel', label: '匹配方式', render: r => esc(r.matchLabel || '未采集') },
      { key: 'bid', label: '出价', num: true, render: r => r.bid === null ? '—' : cpcText(r.bid) },
      { key: 'adgroupName', label: '所属单元' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
    ], d.keywords, { emptyTitle: '该计划没有关键词数据', emptyDesc: '店铺推广/商品定向类单元没有关键词维度；keywordId/出价未采集时显示「未采集」。' });
  }
  if (tab === 'crowds') {
    return table([
      { key: 'name', label: '人群' },
      { key: 'typeLabel', label: '人群类型' },
      { key: 'id', label: '人群 ID' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
    ], d.crowds, { emptyTitle: '该计划没有绑定人群', emptyDesc: '人群消耗来自 dmpDetail.v1，只统计已绑定人群的投放。' });
  }
  if (tab === 'productCreatives') {
    return table([
      { key: 'skuId', label: '投放商品', render: r => esc(r.skuName || r.skuId) },
      { key: 'adName', label: '关联创意' },
      { key: 'category', label: '三级类目' },
      { key: 'matches', label: '定向条数', num: true, render: r => num(r.matches) },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
    ], d.productCreatives, { emptyTitle: '该计划没有商品创意明细', emptyDesc: '商品创意明细 = 商品定向按 SKU × 关联创意拆解，来自 skuDelivery.query。' });
  }
  return table([
    { key: 'skuId', label: '触发 SKU' },
    { key: 'category', label: '三级类目' },
    { key: 'adName', label: '关联创意' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
  ], d.deliveries, { emptyTitle: '该计划没有商品定向数据', emptyDesc: '商品定向来自 skuDelivery.query。' });
}

function renderPlanModal() {
  const p = state.plan;
  const d = p && p.data;
  if (!d || !d.campaign) { closeModal(); return; }
  const c = d.campaign;
  const st = d.struct || {};
  const tabs = KC_TABS.map(t => '<div class="jd-tab ' + (p.tab === t.key ? 'active' : '') +
    '" onclick="kcPlanTab(\'' + t.key + '\')">' + t.label + '（' + num(d.counts[t.key]) + '）</div>').join('');
  const budgetChip = c.budget === null
    ? '<span class="legacy-chip gray">日预算未采集</span>'
    : '<span class="legacy-chip">日预算 ' + money(c.budget) + '</span>';
  const budgetMeta = c.budget === null ? ''
    : '<span class="legacy-muted">预算消耗率 ' + pct(c.budgetUsed) + ' · 实际ROI ' + roiText(c.actualRoi) + '</span>';
  const body = '<div class="stat-row cols-4" style="margin-bottom:12px;">' +
    statCard('计划消耗', money(c.cost), c.name, 'var(--jd-red)') +
    statCard('ROI', roiText(c.roi), '') +
    statCard('CPC', cpcText(c.cpc), '') +
    statCard('点击', num(c.clicks), '') +
    '</div>' +
    '<div class="legacy-toolbar" style="margin-bottom:8px;">' + budgetChip + kcStatusChip(c) + budgetMeta +
    '<button class="btn btn-default btn-sm" onclick="kcOpenBudget()">💰 设置日预算</button></div>' +
    (st.collected ? '' : '<p class="legacy-muted" style="color:var(--jd-red);margin:0 0 8px;">' + esc(st.reason || '计划结构未采集') + '</p>') +
    sortChips([
      ['cost', '消耗'], ['impressions', '展现'], ['clicks', '点击'], ['ctr', 'CTR'],
      ['cpc', 'CPC'], ['orders', '订单'], ['gmv', 'GMV'], ['roi', 'ROI'], ['bid', '出价']
    ], p.sortKey, 'kcDetailSort') +
    (p.tab === 'units' ? '<div class="legacy-toolbar" style="margin-bottom:8px;"><button class="btn btn-default btn-sm" onclick="kcOpenCreateUnit()">+ 新建单元</button><span class="legacy-muted">新建接口未入白名单，提交只做预演</span></div>' : '') +
    '<div class="jd-tabs">' + tabs + '</div>' +
    planTabTable(p.tab, d) +
    '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.note) + '</p>';
  openModal('计划详情 · ' + c.name, body);
}

function kcPlanTab(tab) {
  state.plan.tab = tab;
  renderPlanModal();
}

function kcOpenBudget() {
  const p = state.plan;
  const c = p && p.data && p.data.campaign;
  if (!c) return;
  openModal('设置日预算 · ' + c.name,
    '<div style="font-size:12px;color:var(--text-secondary);line-height:1.9;margin-bottom:10px">' +
    '计划 ID：' + esc(c.id) + '<br>当前日预算：' + (c.budget === null ? '未采集' : money(c.budget)) +
    '<br>当前状态：' + esc(c.statusText || '未采集') + '</div>' +
    '<label style="display:block;margin-bottom:10px">新日预算 <input id="kcBudgetValue" class="search-input" type="number" step="0.01" min="1" max="5000000" value="' +
    esc(c.budget === null ? '' : c.budget) + '" style="width:180px"></label>' +
    '<label style="display:block;margin-bottom:12px">备注（可选） <input id="kcBudgetNote" class="search-input" type="text" maxlength="120" placeholder="例如：大促提预算" style="width:320px"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="kcPreviewBudget()">生成预演 diff</button> ' +
    '<button class="btn btn-default btn-sm" onclick="closeModal()">取消</button>' +
    '<div id="kcBudgetResult" style="margin-top:12px;"></div>' +
    '<p class="legacy-muted" style="margin-top:10px">预演只调用 /api/write/guarded 的 dryRun，不调用京东写接口；真实写入需 L1 全局开关 + L2 能力开关 + L3 dryRun:false + L4 一次性 token。</p>');
}

async function kcPreviewBudget() {
  const p = state.plan;
  const c = p && p.data && p.data.campaign;
  if (!c) return;
  const input = $('kcBudgetValue');
  const noteInput = $('kcBudgetNote');
  const value = Number(input && input.value);
  const box = $('kcBudgetResult');
  if (!Number.isFinite(value) || value < 1 || value > 5000000) {
    if (box) box.innerHTML = '<div style="color:var(--jd-red);">日预算需在 1 ~ 5,000,000 之间。</div>';
    return;
  }
  const res = await autoPost('/api/write/guarded', {
    capability: 'budget',
    method: 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatebudget.v2',
    params: { data: { id: Number(c.id), dayBudget: value }, system: { authType: '0' } },
    dryRun: true,
    value: value,
    from: c.budget,
    planName: c.name,
    note: noteInput ? noteInput.value : '',
    source: 'kc-plan-detail'
  });
  const dd = res.data || {};
  if (!box) return;
  if (!res.ok || !dd.success) {
    box.innerHTML = '<div style="color:var(--jd-red);">预演被拒：' + esc(dd.message || ('HTTP ' + res.status)) + '</div>';
    return;
  }
  const diff = dd.diff || {};
  const disabled = dd.writeDisabled || null;
  box.innerHTML = '<div style="border:1px solid var(--border);border-radius:8px;padding:10px;line-height:1.9;">' +
    '<div><b>预演 diff</b>（' + esc(dd.capabilityLabel || '计划预算') + ' · dryRun=true）</div>' +
    '<div>' + esc(diff.readable || ('日预算 ' + diff.from + ' → ' + diff.to)) + '</div>' +
    '<div class="legacy-muted">from ' + esc(diff.from === null ? '未采集' : diff.from) +
    ' → to ' + esc(diff.to) + ' · delta ' + esc(diff.delta === null ? '—' : diff.delta) +
    ' · ' + esc(diff.deltaPct === null ? '—' : diff.deltaPct + '%') + '</div>' +
    (disabled
      ? '<div style="color:#b45309;margin-top:6px;"><b>写回未启用</b>：' + esc(disabled.message) + '（本次未写京东）</div>'
      : '<div style="color:#15803d;margin-top:6px;">四层开关已开，可凭一次性 token 真实写回</div>') +
    ((dd.warnings || []).length ? '<div class="legacy-muted" style="margin-top:6px;">提示：' + dd.warnings.map(esc).join('；') + '</div>' : '') +
    '<div class="legacy-muted" style="margin-top:6px;">requestId ' + esc(dd.requestId || '—') +
    (dd.confirmToken ? ' · 已生成一次性 token' : ' · 未签发 token') + '</div>' +
    '</div>';
}

async function kcOpenEffect(id) {
  let d;
  try {
    d = await api('/api/legacy/kc/plan?id=' + encodeURIComponent(id) + '&start=' + state.dc.start + '&end=' + state.dc.end);
  } catch (e) {
    openModal('效果', '<div class="empty-hint">' + esc(e.message) + '</div>');
    return;
  }
  const daily = d.daily || [];
  let cum = 0;
  const rows = daily.map(r => {
    cum += r.cost;
    return Object.assign({}, r, { cum: cum });
  });
  const body = '<div class="stat-row cols-4" style="margin-bottom:12px;">' +
    statCard('区间消耗', money(d.campaign ? d.campaign.cost : 0), d.start + ' ~ ' + d.end, 'var(--jd-red)') +
    statCard('点击', num(d.campaign ? d.campaign.clicks : 0), '') +
    statCard('ROI', roiText(d.campaign ? d.campaign.roi : null), '') +
    statCard('CPC', cpcText(d.campaign ? d.campaign.cpc : null), '') +
    '</div>' + table([
      { key: 'date', label: '日期' },
      { key: 'cost', label: '当日消耗', num: true, render: r => money(r.cost) },
      { key: 'cum', label: '累计消耗', num: true, render: r => money(r.cum) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
      { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) }
    ], rows, { emptyTitle: '该区间没有日数据' });
  openModal('效果 · ' + (d.campaign ? d.campaign.name : id), body);
}

// ===================== 关键词管理 =====================

// ===================== 关键词管理（工具批 2） =====================

function kwToggle(name) {
  if (!state.kw.selected) state.kw.selected = {};
  if (state.kw.selected[name]) delete state.kw.selected[name];
  else state.kw.selected[name] = true;
  renderPage();
}
function kwClearSel() { state.kw.selected = {}; renderPage(); }
function kwSelectedNames() { return Object.keys(state.kw.selected || {}); }

function guardLine(g) {
  if (!g) return '';
  const bits = [];
  bits.push('护栏结论：' + (g.decision || '未知') + (g.layer ? '（' + g.layer + '）' : ''));
  if (g.writeDisabled && g.writeDisabled.message) bits.push(g.writeDisabled.message);
  if (g.diff && g.diff.readable) bits.push('diff：' + g.diff.readable);
  if (g.message) bits.push(g.message);
  if (g.auditId) bits.push('审计 ID：' + g.auditId);
  return bits.map(esc).join('<br>');
}

function actionRowsTable(rows) {
  return table([
    { key: 'name', label: '对象' },
    { key: 'from', label: '原值', render: r => (r.from === null || r.from === undefined) ? '—' : esc(String(r.from)) },
    { key: 'to', label: '新值', render: r => (r.to === null || r.to === undefined) ? '—' : esc(String(r.to)) },
    {
      key: 'blocked', label: '状态',
      render: r => r.blocked
        ? '<span style="color:var(--jd-red);">blocked</span>'
        : '<span style="color:#15803d;">预演通过</span>'
    },
    { key: 'reason', label: '原因' }
  ], rows, { emptyTitle: '没有可展示的行' });
}

function writeLayersHtml(st) {
  if (!st) return '<div class="legacy-muted">写回开关状态读取失败；本次结果仍是预演，未调用京东写接口。</div>';
  const layers = st.layers || [];
  const on = layers.filter(l => l.enabled).length;
  return '<div class="panel" style="margin-top:10px;border-left:4px solid ' + (st.writeEnabled ? '#b45309' : '#15803d') + ';">' +
    '<div class="panel-body" style="font-size:13px;">' +
    '<b>' + (st.writeEnabled && st.capabilityEnabled ? '写回开关部分开启' : '写回未启用（仅预演）') + '</b>' +
    '<span class="legacy-muted"> · 四层开关 ' + on + ' / ' + layers.length + ' 层满足</span><br>' +
    layers.map(l => '· ' + esc(l.key) + ' ' + esc(l.label) + '：<b style="color:' + (l.enabled ? '#b45309' : '#15803d') + ';">' +
      (l.enabled ? '开/满足' : '关') + '</b> <span class="legacy-muted">' + esc(l.detail || '') + '</span>').join('<br>') +
    '<br><span class="legacy-muted">真实写入需要 L1=1、对应 L2 能力开启、L4 一次性 token；本次未签发 token。</span>' +
    '</div></div>';
}

function toolResultModal(title, d, writeStatus) {
  const rowsHtml = actionRowsTable(d.rows || []);
  const guardedHtml = d.guarded
    ? '<div class="panel" style="margin-top:12px;border-left:4px solid ' + (d.blocked ? 'var(--jd-red)' : '#15803d') + ';"><div class="panel-body" style="font-size:13px;">' +
      guardLine(d.guarded) + '</div></div>'
    : '';
  const banner = d.blocked
    ? '<div class="panel" style="border-left:4px solid var(--jd-red);margin-bottom:12px;"><div class="panel-body" style="color:var(--jd-red);font-size:13px;">blocked：' +
      esc(d.reason || '该动作未进入写回白名单，未下发京东') + '</div></div>'
    : '<div class="panel" style="border-left:4px solid #15803d;margin-bottom:12px;"><div class="panel-body" style="color:#15803d;font-size:13px;">预演通过：只生成 diff，未调用京东写接口。' +
      '<b>本次写回未启用</b>（见下方四层开关）。</div></div>';
  openModal(title, banner + rowsHtml + guardedHtml + (writeStatus ? writeLayersHtml(writeStatus) : '') + '<p class="legacy-muted" style="margin-top:10px;">' + esc(d.note || '') + '</p>');
}

async function renderKwords(seq) {
  $('content').innerHTML = '<div class="legacy-loading">加载中…</div>';
  let d;
  try {
    d = await api('/api/legacy/keywords?start=' + state.dc.start + '&end=' + state.dc.end +
      '&sort=' + state.kw.sort + '&order=' + state.kw.order + '&page=' + state.kw.page +
      '&search=' + encodeURIComponent(state.kw.search));
  } catch (e) {
    if (seq === state.seq) $('content').innerHTML = pageHead('关键词管理', '跨计划关键词总览', '') + errorBox('关键词加载失败', e);
    return;
  }
  if (seq !== state.seq) return;
  window.__kwTargets = d.targets || [];
  const s = d.summary || {};
  const st = d.struct || {};
  const sel = kwSelectedNames();
  let html = pageHead('关键词管理', '跨计划关键词总览 · ' + d.start + ' ~ ' + d.end + '（' + d.days + ' 天）', '<span class="legacy-chip">只读 + 预演</span>');
  html += '<div class="stat-row cols-4">' +
    statCard('关键词数', num(s.keywords), '覆盖 ' + num(s.adgroups) + ' 个单元 / ' + num(s.campaigns) + ' 个计划', 'var(--jd-red)') +
    statCard('关键词消耗', money(s.cost), '小于快车整体消耗', 'var(--jd-red)') +
    statCard('关键词 ROI', roiText(s.roi), 'GMV / 消耗') +
    statCard('keywordId 覆盖', pct(st.coverage), '结构表 ' + num(st.keywords) + ' 词 / 出价 ' + num(st.withBid) + ' 条',
      st.coverage < 0.01 ? 'var(--jd-red)' : '') +
    '</div>';
  if (!st.coverage) {
    html += '<p class="legacy-muted" style="color:var(--jd-red);">keywordId / 匹配方式 / 出价未采集：keyword.list.v2 需要凭证执行 npm run collect:legacy，当前显示「未采集」，改价/删词会标 blocked。</p>';
  }
  html += '<div class="legacy-toolbar">' +
    '<label>开始 <input type="date" class="search-input" value="' + esc(state.dc.start) + '" onchange="kcStart(this.value)"></label>' +
    '<label>结束 <input type="date" class="search-input" value="' + esc(state.dc.end) + '" onchange="kcEnd(this.value)"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="kwApply()">查询</button>' +
    '<input class="search-input" id="kwSearch" placeholder="词信息查询：输入关键词" value="' + esc(state.kw.search) + '">' +
    '<button class="btn btn-default btn-sm" onclick="kwSearch()">查词</button>' +
    '<button class="btn btn-default btn-sm" onclick="kwOpenSuggest()">🔍 拓词</button>' +
    '<button class="btn btn-default btn-sm" onclick="kwOpenAdd()">➕ 添加关键词</button>' +
    '<span class="legacy-muted">第 ' + d.page + ' / ' + d.totalPages + ' 页</span></div>';
  if (sel.length) {
    html += '<div class="legacy-toolbar" style="background:#fff7f6;border:1px solid #ffd6d2;border-radius:6px;padding:6px 10px;">' +
      '<strong>已选 ' + sel.length + ' 个词</strong>' +
      '<button class="btn btn-default btn-sm" onclick="kwBatchBid()">批量改价</button>' +
      '<button class="btn btn-default btn-sm" onclick="kwBatchDelete()">批量删词</button>' +
      '<button class="btn btn-default btn-sm" onclick="kwClearSel()">清空选择</button></div>';
  }
  html += sortChips([['cost', '消耗'], ['roi', 'ROI'], ['clicks', '点击'], ['orders', '订单']], d.sort, 'kwSort');
  html += panel('🔑 关键词总览（' + num(d.total || s.keywords) + '）', table([
    {
      key: 'sel', label: '选',
      render: r => '<input type="checkbox" ' + (state.kw.selected[r.name] ? 'checked' : '') +
        ' onclick="event.stopPropagation()" onchange="kwToggle(\'' + esc(r.name) + '\')">'
    },
    { key: 'name', label: '关键词' },
    { key: 'keywordId', label: 'keywordId', render: r => r.keywordId ? esc(r.keywordId) : '<span style="color:#b45309;">未采集</span>' },
    { key: 'matchLabel', label: '匹配方式', render: r => esc(r.matchLabel || '未采集') },
    { key: 'bid', label: '出价', num: true, render: r => r.bid === null ? '—' : cpcText(r.bid) },
    { key: 'targetingType', label: '定向类型' },
    { key: 'campaigns', label: '计划', num: true, render: r => num(r.campaigns) },
    { key: 'adgroups', label: '单元', num: true, render: r => num(r.adgroups) },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
    { key: 'quality', label: '质量分', render: () => '<span style="color:#b45309;" title="' + esc((d.quality || {}).reason || '') + '">未采集</span>' },
    {
      key: 'ops', label: '操作',
      render: r => '<button class="btn btn-default btn-xs" onclick="event.stopPropagation();kwOpenBid(\'' + esc(r.name) + '\')">改价</button>'
    }
  ], d.rows, {
    emptyTitle: '当前区间没有关键词数据',
    emptyDesc: '先执行 npm run collect:legacy 采集该区间。',
    rowAttr: r => 'class="dc-acc-row" onclick="kwOpenDetail(\'' + esc(r.name) + '\')" title="点击查看关键词详情"'
  }));
  html += '<div class="legacy-toolbar" style="justify-content:flex-end;">' +
    '<button class="btn btn-default btn-sm" onclick="kwPage(' + (d.page - 1) + ')"' + (d.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
    '<button class="btn btn-default btn-sm" onclick="kwPage(' + (d.page + 1) + ')"' + (d.page >= d.totalPages ? ' disabled' : '') + '>下一页</button></div>';
  html += '<div style="margin-top:16px;">' + panel('📈 出价历史（本地预演记录）',
    '<p class="legacy-muted">' + esc((d.bidHistory || {}).reason || '') + '</p>' +
    '<p>本地记录 ' + num((d.bidHistory || {}).localRows) + ' 条。京东侧调价历史未采集，开通后可按 keywordId 对齐。</p>' +
    '<p class="legacy-muted">质量分：' + esc((d.quality || {}).reason || '') + '</p>') + '</div>';
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.note) + '</p>';
  $('content').innerHTML = html;
}

function kwSearch() {
  const el = $('kwSearch');
  state.kw.search = el ? el.value.trim() : '';
  state.kw.page = 1;
  renderPage();
}
function kwSort(f) {
  if (state.kw.sort === f) state.kw.order = state.kw.order === 'desc' ? 'asc' : 'desc';
  else { state.kw.sort = f; state.kw.order = 'desc'; }
  state.kw.page = 1;
  renderPage();
}
function kwApply() { state.kw.page = 1; renderPage(); }
function kwPage(n) {
  if (n < 1) return;
  state.kw.page = n;
  renderPage();
}

function kwDateQuery() {
  return '&start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end);
}

async function kwOpenDetail(name) {
  openDrawer('关键词详情 · ' + name, '<div class="legacy-loading">加载中…</div>');
  let d;
  try {
    d = await api('/api/legacy/keyword?name=' + encodeURIComponent(name) + kwDateQuery());
  } catch (e) {
    openDrawer('关键词详情 · ' + name, emptyBox('加载失败', esc(e.message)));
    return;
  }
  const t = d.totals || {};
  let body = '<div class="stat-row cols-3">' +
    statCard('消耗', money(t.cost), d.start + ' ~ ' + d.end) +
    statCard('ROI', roiText(t.roi), 'GMV ' + money(t.gmv)) +
    statCard('点击 / CPC', num(t.clicks) + ' / ' + cpcText(t.cpc), '') +
    '</div>';
  body += '<div class="legacy-toolbar">' +
    '<button class="btn btn-primary btn-sm" onclick="kwOpenBid(\'' + esc(name) + '\')">改价预演</button>' +
    '<button class="btn btn-default btn-sm" onclick="kwDeleteOne(\'' + esc(name) + '\')">删除预演</button>' +
    '<span class="legacy-chip">质量分：未采集</span></div>';
  body += panel('结构（keyword.list.v2）', d.structCollected ? table([
    { key: 'keywordId', label: 'keywordId' },
    { key: 'campaignName', label: '计划' },
    { key: 'adgroupName', label: '单元' },
    { key: 'matchLabel', label: '匹配方式' },
    { key: 'bid', label: '出价', num: true, render: r => r.bid === null ? '—' : cpcText(r.bid) },
    { key: 'status', label: '状态', render: r => esc(r.status || '—') }
  ], d.structs, {}) : emptyBox('结构未采集', 'keyword.list.v2 未返回该词的结构；keywordId 与出价显示为空，不用模拟值。'));
  body += '<div style="margin-top:12px;">' + panel('按计划 / 单元', table([
    { key: 'campaignName', label: '计划' },
    { key: 'adgroupName', label: '单元' },
    { key: 'targetingType', label: '定向' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
  ], d.placements || [], { emptyTitle: '没有投放明细' })) + '</div>';
  body += '<div style="margin-top:12px;">' + panel('分日', table([
    { key: 'date', label: '日期' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
    { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) }
  ], d.daily || [], { emptyTitle: '没有日数据' })) + '</div>';
  body += '<div style="margin-top:12px;">' + panel('出价历史（本看板预演）', table([
    { key: 'createdAt', label: '时间' },
    { key: 'from', label: '原出价', num: true, render: r => r.from === null ? '—' : cpcText(r.from) },
    { key: 'to', label: '新出价', num: true, render: r => r.to === null ? '—' : cpcText(r.to) },
    { key: 'status', label: '状态', render: r => esc(r.status || '') },
    { key: 'note', label: '说明' }
  ], d.bidHistory || [], { emptyTitle: '还没有本地出价预演记录', emptyDesc: '点击「改价预演」后会记录在此。' })) + '</div>';
  body += '<p class="legacy-muted">' + esc(d.note) + '</p>';
  openDrawer('关键词详情 · ' + name, body);
}

async function kwOpenBid(name) {
  openModal('改价 · ' + name, '<div class="legacy-loading">加载结构中…</div>');
  let d;
  try {
    d = await api('/api/legacy/keyword?name=' + encodeURIComponent(name) + kwDateQuery());
  } catch (e) {
    openModal('改价 · ' + name, emptyBox('加载失败', esc(e.message)));
    return;
  }
  const structs = d.structs || [];
  if (!structs.length) {
    openModal('改价 · ' + name, emptyBox('缺少 keywordId / 单元',
      'keyword.list.v2 未采集到该词结构，无法定位京东侧关键词，改价会标 blocked。请先执行 npm run collect:legacy 补采。'));
    return;
  }
  window.__kwStructs = structs;
  const opts = structs.map((s, i) =>
    '<option value="' + i + '">' + esc(s.campaignName || '计划') + ' / ' + esc(s.adgroupName || '单元') +
    ' · keywordId ' + esc(s.keywordId) + ' · 当前出价 ' + (s.bid === null ? '—' : s.bid) + '</option>').join('');
  openModal('改价 · ' + name,
    '<div class="form-group" style="margin-bottom:10px;"><label>关键词结构（keyword.list.v2）</label>' +
    '<select id="kwBidStruct" style="width:100%">' + opts + '</select></div>' +
    '<div class="form-group" style="margin-bottom:10px;"><label>新出价（元，0.01 ~ 100）</label>' +
    '<input id="kwBidValue" class="search-input" type="number" step="0.01" min="0.01" max="100" value="' +
    (structs[0].bid === null ? '' : structs[0].bid) + '"></div>' +
    '<p class="legacy-muted">提交只调用 /api/write/guarded（dryRun=true）做预演：不签发 token、不调京东写接口；结果会记入本地出价历史。</p>' +
    '<button class="btn btn-primary" onclick="kwSubmitBid(\'' + esc(name) + '\')">提交预演</button>');
}

async function kwSubmitBid(name) {
  const structs = window.__kwStructs || [];
  const idx = Number(($('kwBidStruct') || {}).value || 0);
  const s = structs[idx];
  const bid = Number(($('kwBidValue') || {}).value);
  if (!s) { openModal('改价', '请选择关键词结构'); return; }
  if (!(bid >= 0.01 && bid <= 100)) { openModal('改价', '出价需在 0.01 ~ 100 之间'); return; }
  const res = await autoPost('/api/legacy/keyword/action', {
    action: 'bid', name: name, keywordId: s.keywordId, adgroupId: s.adgroupId,
    campaignId: s.campaignId, from: s.bid, bid: bid
  });
  if (!res.ok) { openModal('改价失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  let ws = null;
  try { ws = await api('/api/write/status'); } catch (e) { ws = null; }
  toolResultModal('改价预演 · ' + name, res.data, ws);
  renderPage();
}

async function kwBatchBid() {
  const names = kwSelectedNames();
  if (!names.length) { openModal('批量改价', '请先勾选关键词'); return; }
  openModal('批量改价', '<div class="legacy-loading">读取 ' + names.length + ' 个词的结构…</div>');
  const rows = [];
  for (const nm of names.slice(0, 20)) {
    try {
      const d = await api('/api/legacy/keyword?name=' + encodeURIComponent(nm) + kwDateQuery());
      const s = (d.structs || [])[0] || null;
      rows.push({
        name: nm,
        keywordId: s ? s.keywordId : null,
        adgroupId: s ? s.adgroupId : null,
        campaignId: s ? s.campaignId : null,
        from: s ? s.bid : null
      });
    } catch (e) {
      rows.push({ name: nm, keywordId: null, adgroupId: null, campaignId: null, from: null });
    }
  }
  window.__kwBatchRows = rows;
  openModal('批量改价（' + rows.length + ' 个词）',
    '<div class="form-group" style="margin-bottom:10px;"><label>统一新出价（元，0.01 ~ 100）</label>' +
    '<input id="kwBatchBidValue" class="search-input" type="number" step="0.01" min="0.01" max="100" value="1.00"></div>' +
    table([
      { key: 'name', label: '关键词' },
      { key: 'keywordId', label: 'keywordId', render: r => r.keywordId || '<span style="color:#b45309;">未采集</span>' }
    ], rows, {}) +
    '<p class="legacy-muted">缺 keywordId 的词会标 blocked，不会伪造预演。</p>' +
    '<button class="btn btn-primary" onclick="kwSubmitBatchBid()">提交预演</button>');
}

async function kwSubmitBatchBid() {
  const rows = (window.__kwBatchRows || []).slice();
  const bid = Number(($('kwBatchBidValue') || {}).value);
  if (!(bid >= 0.01 && bid <= 100)) { openModal('批量改价', '出价需在 0.01 ~ 100 之间'); return; }
  const res = await autoPost('/api/legacy/keyword/action', {
    action: 'batch-bid', items: rows.map(r => Object.assign({}, r, { bid: bid }))
  });
  if (!res.ok) { openModal('批量改价失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  toolResultModal('批量改价预演', res.data);
  renderPage();
}

async function kwBatchDelete() {
  const names = kwSelectedNames();
  if (!names.length) { openModal('批量删词', '请先勾选关键词'); return; }
  if (!window.confirm('对选中的 ' + names.length + ' 个词做删除预演？删词接口未进入白名单，只会返回 blocked 与提交参数。')) return;
  const rows = [];
  for (const nm of names.slice(0, 30)) {
    try {
      const d = await api('/api/legacy/keyword?name=' + encodeURIComponent(nm) + kwDateQuery());
      const s = (d.structs || [])[0] || null;
      rows.push({ name: nm, keywordId: s ? s.keywordId : null, adgroupId: s ? s.adgroupId : null, campaignId: s ? s.campaignId : null });
    } catch (e) { rows.push({ name: nm, keywordId: null, adgroupId: null, campaignId: null }); }
  }
  const res = await autoPost('/api/legacy/keyword/action', { action: 'batch-delete', items: rows });
  if (!res.ok) { openModal('批量删词失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  toolResultModal('批量删词预演', res.data);
}

async function kwDeleteOne(name) {
  openModal('删除预演 · ' + name, '<div class="legacy-loading">读取结构…</div>');
  let d;
  try {
    d = await api('/api/legacy/keyword?name=' + encodeURIComponent(name) + kwDateQuery());
  } catch (e) { openModal('删除预演', esc(e.message)); return; }
  const s = (d.structs || [])[0] || null;
  const res = await autoPost('/api/legacy/keyword/action', {
    action: 'delete', name: name, keywordId: s ? s.keywordId : null,
    adgroupId: s ? s.adgroupId : null, campaignId: s ? s.campaignId : null
  });
  if (!res.ok) { openModal('删除预演失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  toolResultModal('删除预演 · ' + name, res.data);
}

function kwOpenSuggest() {
  openModal('拓词 · 官方推荐词',
    '<div class="legacy-toolbar">' +
    '<label>推词来源 <select id="kwSuggestMode" class="search-input">' +
    '<option value="boot">核心词</option><option value="sku">商品 SKU</option><option value="shop">店铺</option>' +
    '</select></label>' +
    '<input id="kwSuggestKey" class="search-input" placeholder="核心词 / SKU / 店铺 ID" value="' + esc(state.kw.search) + '">' +
    '<input id="kwSuggestLimit" class="search-input" type="number" min="5" max="100" value="30" style="width:80px;">' +
    '<button class="btn btn-primary btn-sm" onclick="kwFetchSuggest()">拉取</button></div>' +
    '<div id="kwSuggestBox" class="legacy-muted">官方推词接口未采集时，会退回已采集的搜索词报表；不生成模拟推荐词。</div>');
}

async function kwFetchSuggest() {
  const mode = (($('kwSuggestMode') || {}).value) || 'boot';
  const kw = (($('kwSuggestKey') || {}).value || '').trim();
  const limit = (($('kwSuggestLimit') || {}).value) || 30;
  const box = $('kwSuggestBox');
  if (box) box.innerHTML = '<div class="legacy-loading">拉取中…</div>';
  let d;
  try {
    d = await api('/api/legacy/keyword/suggest?mode=' + mode + '&keyword=' + encodeURIComponent(kw) + '&limit=' + limit + kwDateQuery());
  } catch (e) {
    if (box) box.innerHTML = '<p style="color:var(--jd-red);">' + esc(e.message) + '</p>';
    return;
  }
  if (!box) return;
  let html = '<div class="panel" style="border-left:4px solid var(--jd-red);margin-bottom:10px;"><div class="panel-body" style="font-size:13px;color:var(--jd-red);">' +
    'blocked：' + esc(d.reason) + '</div></div>';
  html += '<p class="legacy-muted">' + esc(d.note) + '</p>';
  html += table([
    { key: 'word', label: '搜索词（真实采集）' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
    { key: 'orders', label: '订单', num: true, render: r => num(r.orders) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) }
  ], d.searchWords || [], { emptyTitle: '没有匹配的搜索词', emptyDesc: '搜索词报表只采集近 7 天窗口，换个词或区间再试。' });
  html += '<p class="legacy-muted">来源：' + esc(d.searchWordSource) + '</p>';
  box.innerHTML = html;
}

function kwOpenAdd() {
  const targets = window.__kwTargets || [];
  if (!targets.length) {
    openModal('添加关键词', emptyBox('缺少可加词的单元',
      'keyword.list.v2 结构表为空：没有计划/单元 ID，无法定位京东侧加词目标。加词接口本身也未进入写回白名单，补采后仍只会预演。'));
    return;
  }
  const opts = targets.map((t, i) =>
    '<option value="' + i + '">' + esc(t.campaignName) + ' / ' + esc(t.adgroupName) + '（单元 ' + esc(t.adgroupId) + '）</option>').join('');
  openModal('添加关键词',
    '<div class="form-group" style="margin-bottom:10px;"><label>目标计划 / 单元</label>' +
    '<select id="kwAddTarget" style="width:100%">' + opts + '</select></div>' +
    '<div class="form-group" style="margin-bottom:10px;"><label>关键词（逗号或空格分隔）</label>' +
    '<textarea id="kwAddWords" rows="3" style="width:100%" placeholder="例如：羽绒服,加厚外套"></textarea></div>' +
    '<div class="legacy-toolbar">' +
    '<label>出价 <input id="kwAddBid" class="search-input" type="number" step="0.01" min="0.01" max="100" value="0.80" style="width:90px;"></label>' +
    '<label>匹配 <select id="kwAddMatch" class="search-input">' +
    '<option value="1">精确匹配</option><option value="2" selected>短语匹配</option><option value="3">切词匹配</option></select></label></div>' +
    '<p class="legacy-muted">keyword.add.v2 未进入 write_guard 白名单：提交只返回 blocked 与完整 payload，不写京东。</p>' +
    '<button class="btn btn-primary" onclick="kwSubmitAdd()">提交预演</button>');
}

async function kwSubmitAdd() {
  const targets = window.__kwTargets || [];
  const idx = Number(($('kwAddTarget') || {}).value || 0);
  const t = targets[idx];
  const words = (($('kwAddWords') || {}).value || '').trim();
  const bid = Number(($('kwAddBid') || {}).value);
  const matchType = (($('kwAddMatch') || {}).value) || '2';
  if (!t) { openModal('添加关键词', '请选择目标单元'); return; }
  if (!words) { openModal('添加关键词', '请输入至少一个关键词'); return; }
  const res = await autoPost('/api/legacy/keyword/action', {
    action: 'add', words: words, bid: bid, matchType: matchType,
    adgroupId: t.adgroupId, planName: t.campaignName
  });
  if (!res.ok) { openModal('添加失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  const d = res.data;
  let extra = '';
  if (d.payload) {
    extra = '<div class="panel" style="margin-top:10px;"><div class="panel-body"><div class="legacy-muted">待提交 payload（未下发）</div><pre style="white-space:pre-wrap;font-size:12px;">' +
      esc(JSON.stringify(d.payload, null, 2)) + '</pre></div></div>';
  }
  toolResultModal('添加关键词预演', d);
  if (extra) $('modalBox').insertAdjacentHTML('beforeend', extra);
}

// ===================== DMP 人群（工具批 2） =====================

function miniTrend(daily) {
  const rows = (daily || []).slice(-30);
  if (rows.length < 2) return '<p class="legacy-muted">日趋势数据不足（少于 2 天）。</p>';
  const w = 560;
  const h = 120;
  const pad = 12;
  const max = Math.max.apply(null, rows.map(r => Number(r.cost) || 0).concat([1]));
  const pts = rows.map((r, i) => [
    pad + i * (w - 2 * pad) / (rows.length - 1),
    h - pad - ((Number(r.cost) || 0) / max) * (h - 2 * pad)
  ]);
  const poly = pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
  return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:120px;background:#fff;">' +
    '<polyline fill="none" stroke="#e1251b" stroke-width="2" points="' + poly + '"/>' +
    '<text x="' + pad + '" y="12" font-size="10" fill="#888">峰值 ' + money(max) + '</text>' +
    '<text x="' + (w - pad) + '" y="12" font-size="10" fill="#888" text-anchor="end">' + esc(rows[rows.length - 1].date) + '</text>' +
    '</svg>';
}

async function renderDmp(seq) {
  $('content').innerHTML = '<div class="legacy-loading">加载中…</div>';
  let d;
  try {
    d = await api('/api/legacy/dmp?start=' + state.dc.start + '&end=' + state.dc.end +
      '&category=' + state.dmp.category + '&sort=' + state.dmp.sort + '&order=' + state.dmp.order + '&page=' + state.dmp.page);
  } catch (e) {
    if (seq === state.seq) $('content').innerHTML = pageHead('DMP人群管理', '人群列表（只读）', '') + errorBox('DMP加载失败', e);
    return;
  }
  if (seq !== state.seq) return;
  window.__dmpAssets = d.assets || [];
  const s = d.summary || {};
  const asum = d.assetSummary || {};
  let html = pageHead('DMP人群管理', '人群资产 + 人群列表 · ' + d.start + ' ~ ' + d.end + '（' + d.days + ' 天）',
    '<span class="legacy-chip">只读 + 本地档案</span>');
  html += '<div class="stat-row cols-4">' +
    statCard('人群数', num(s.crowds), '已绑定并产生投放', 'var(--jd-red)') +
    statCard('人群消耗', money(s.cost), 'dmpDetail.v1', 'var(--jd-red)') +
    statCard('人群 ROI', roiText(s.roi), 'GMV / 消耗') +
    statCard('本地资产', num(asum.total), '启用 ' + num(asum.active) + ' / 暂停 ' + num(asum.paused) + ' / 已绑定 ' + num(asum.bound)) +
    '</div>';
  html += '<div class="legacy-toolbar">' +
    '<label>开始 <input type="date" class="search-input" value="' + esc(state.dc.start) + '" onchange="kcStart(this.value)"></label>' +
    '<label>结束 <input type="date" class="search-input" value="' + esc(state.dc.end) + '" onchange="kcEnd(this.value)"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="dmpApply()">查询</button>' +
    '<button class="btn btn-default btn-sm" onclick="dmpOpenAsset()">➕ 新建人群包</button>' +
    '<span class="legacy-muted">第 ' + d.page + ' / ' + d.totalPages + ' 页 · 共 ' + num(d.total) + ' 个人群</span></div>';

  html += '<div class="stat-row cols-4">' + (d.assetCategories || []).map(cat =>
    '<div class="stat-card" style="cursor:pointer;' + (state.dmp.category === cat.key ? 'border-color:var(--jd-red);' : '') + '" onclick="dmpCategory(\'' + esc(cat.key) + '\')">' +
    '<div class="s-label">' + esc(cat.label) + (state.dmp.category === cat.key ? ' · 已筛选' : '') + '</div>' +
    '<div class="s-value">' + num(cat.assets) + '</div>' +
    '<div class="s-change">启用 ' + num(cat.active) + ' · 绑定消耗 ' + money(cat.cost) + '</div></div>').join('') + '</div>';

  html += panel('🗂️ 本地人群资产（' + num(asum.total) + '）', table([
    { key: 'name', label: '名称' },
    { key: 'category', label: '分类' },
    { key: 'crowdType', label: '类型', render: r => esc(r.crowdType || '—') },
    { key: 'tagKey', label: '标签', render: r => r.tagKey ? esc(r.tagKey) : '—' },
    {
      key: 'jdCrowdId', label: '京东人群 ID',
      render: r => r.jdCrowdId ? esc(r.jdCrowdId) : '<span style="color:#b45309;">未绑定</span>'
    },
    {
      key: 'status', label: '状态',
      render: r => r.status === 'active' ? '<span class="legacy-chip">启用</span>' : '<span class="legacy-chip gray">暂停</span>'
    },
    { key: 'coverEstimate', label: '覆盖量估算', num: true, render: r => r.coverEstimate === null ? '—' : num(r.coverEstimate) },
    { key: 'bound', label: '绑定消耗', num: true, render: r => r.metrics ? money(r.metrics.cost) : '—' },
    {
      key: 'ops', label: '操作',
      render: r => '<button class="btn btn-default btn-xs" onclick="event.stopPropagation();dmpAssetAction(\'' + esc(r.id) + '\',\'' +
        (r.status === 'active' ? 'pause' : 'resume') + '\')">' + (r.status === 'active' ? '暂停' : '恢复') + '</button> ' +
        '<button class="btn btn-default btn-xs" onclick="event.stopPropagation();dmpOpenAsset(\'' + esc(r.id) + '\')">编辑</button> ' +
        '<button class="btn btn-default btn-xs" onclick="event.stopPropagation();dmpAssetAction(\'' + esc(r.id) + '\',\'delete\')">删除</button>'
    }
  ], d.assets || [], {
    emptyTitle: '本地还没有人群资产',
    emptyDesc: '点「新建人群包」写入看板本地档案；京东 DMP 侧不会同步创建（接口未进白名单）。'
  }) + '<p class="legacy-muted" style="margin-top:8px;">覆盖量：' + esc(d.coverage.reason) +
    ' 已手工填写 ' + num(d.coverage.manualAssets) + ' 条。</p>');

  html += '<div style="margin-top:16px;">' + panel('🏷️ 标签体系（已采集 crowdTypeLabel）', table([
    { key: 'label', label: '标签' },
    { key: 'crowds', label: '人群数', num: true, render: r => num(r.crowds) },
    { key: 'campaigns', label: '计划数', num: true, render: r => num(r.campaigns) },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'source', label: '来源' }
  ], d.tags || [], {
    emptyTitle: '没有已采集的人群标签',
    emptyDesc: '先采集 dmpDetail.v1；官方标签接口 tag.list.v1 未授权时不做虚拟标签树。'
  }) + '<p class="legacy-muted" style="margin-top:8px;">' + esc(d.tagApi.reason) + '</p>') + '</div>';

  if (state.dmp.category !== 'all') {
    html += '<p class="legacy-muted">当前筛选：' + esc((d.categories.find(c => c.key === state.dmp.category) || {}).label || '') +
      ' <span class="legacy-chip gray" style="cursor:pointer;" onclick="dmpCategory(\'all\')">查看全部</span></p>';
  }
  html += sortChips([['cost', '消耗'], ['roi', 'ROI'], ['clicks', '点击']], d.sort, 'dmpSort');
  html += panel('👥 人群列表（' + num(d.total) + '）', table([
    { key: 'name', label: '人群' },
    { key: 'typeLabel', label: '类型' },
    { key: 'id', label: '人群 ID' },
    { key: 'campaigns', label: '计划', num: true, render: r => num(r.campaigns) },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'cpc', label: 'CPC', num: true, render: r => cpcText(r.cpc) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
    { key: 'cover', label: '覆盖量', num: true, render: () => '—' }
  ], d.rows, {
    emptyTitle: '当前区间没有人群投放数据',
    emptyDesc: '先执行 npm run collect:legacy 采集该区间。',
    rowAttr: r => 'class="dc-acc-row" onclick="dmpOpenDetail(\'' + esc(r.id) + '\')" title="点击查看人群详情"'
  }));
  html += '<div class="legacy-toolbar" style="justify-content:flex-end;">' +
    '<button class="btn btn-default btn-sm" onclick="dmpPage(' + (d.page - 1) + ')"' + (d.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
    '<button class="btn btn-default btn-sm" onclick="dmpPage(' + (d.page + 1) + ')"' + (d.page >= d.totalPages ? ' disabled' : '') + '>下一页</button></div>';
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.note) + '<br>' + esc(d.crowdPacks.reason) + '</p>';
  $('content').innerHTML = html;
}

function dmpCategory(k) { state.dmp.category = k; state.dmp.page = 1; renderPage(); }
function dmpSort(f) {
  if (state.dmp.sort === f) state.dmp.order = state.dmp.order === 'desc' ? 'asc' : 'desc';
  else { state.dmp.sort = f; state.dmp.order = 'desc'; }
  renderPage();
}
function dmpApply() { state.dmp.page = 1; renderPage(); }
function dmpPage(n) { if (n < 1) return; state.dmp.page = n; renderPage(); }

function dmpOpenAsset(id) {
  const a = id ? (window.__dmpAssets || []).find(x => x.id === id) : null;
  const cats = ['人群推广', '关键词中的人群', '活动计划人群', '站外广告人群'];
  const types = ['自助上传人群', '规则组合人群', 'Lookalike 扩量人群', '标签人群'];
  const opts = cats.map(c => '<option value="' + esc(c) + '"' + (a && a.category === c ? ' selected' : '') + '>' + esc(c) + '</option>').join('');
  const typeOpts = ['', '自助上传人群', '规则组合人群', 'Lookalike 扩量人群', '标签人群'].map(c =>
    '<option value="' + esc(c) + '"' + (a && (a.crowdType || '') === c ? ' selected' : '') + '>' + (c || '未标注') + '</option>').join('');
  window.__dmpEditing = a ? a.id : '';
  openModal(a ? '编辑人群资产 · ' + a.name : '新建人群包（本地档案）',
    '<div class="form-group" style="margin-bottom:10px;"><label>名称</label>' +
    '<input id="dmpAssetName" class="search-input" style="width:100%" value="' + esc(a ? a.name : '') + '" placeholder="例如：高复购女性包"></div>' +
    '<div class="legacy-toolbar">' +
    '<label>分类 <select id="dmpAssetCategory" class="search-input">' + opts + '</select></label>' +
    '<label>类型 <select id="dmpAssetType" class="search-input">' + typeOpts + '</select></label></div>' +
    '<div class="legacy-toolbar">' +
    '<label>标签 <input id="dmpAssetTag" class="search-input" value="' + esc(a ? (a.tagKey || '') : '') + '" placeholder="如 京选人群"></label>' +
    '<label>京东人群 ID <input id="dmpAssetJdId" class="search-input" value="' + esc(a ? (a.jdCrowdId || '') : '') + '" placeholder="可空"></label></div>' +
    '<div class="legacy-toolbar">' +
    '<label>覆盖量估算 <input id="dmpAssetCover" class="search-input" type="number" min="0" step="1" value="' +
    (a && a.coverEstimate !== null ? a.coverEstimate : '') + '" placeholder="手工填写"></label></div>' +
    '<div class="form-group" style="margin:10px 0;"><label>备注</label>' +
    '<input id="dmpAssetNote" class="search-input" style="width:100%" value="' + esc(a ? (a.note || '') : '') + '"></div>' +
    '<p class="legacy-muted">只写看板本地档案：京东 DMP 新建/删除/启停接口未进入 write_guard 白名单，保存后不会同步京东。</p>' +
    '<button class="btn btn-primary" onclick="dmpSubmitAsset()">' + (a ? '保存本地档案' : '创建本地档案') + '</button>');
}

async function dmpSubmitAsset() {
  const id = window.__dmpEditing || '';
  const body = {
    action: id ? 'update' : 'create',
    id: id || undefined,
    name: (($('dmpAssetName') || {}).value || '').trim(),
    category: (($('dmpAssetCategory') || {}).value) || '人群推广',
    crowdType: (($('dmpAssetType') || {}).value) || '',
    tagKey: (($('dmpAssetTag') || {}).value || '').trim(),
    jdCrowdId: (($('dmpAssetJdId') || {}).value || '').trim(),
    coverEstimate: (($('dmpAssetCover') || {}).value || ''),
    note: (($('dmpAssetNote') || {}).value || '').trim()
  };
  const res = await autoPost('/api/legacy/dmp/asset', body);
  const d = res.data || {};
  if (!res.ok || !d.success) {
    openModal('保存失败', '<div class="empty-hint">' + esc(d.message || ('HTTP ' + res.status)) + '</div>');
    return;
  }
  openModal('本地档案已保存',
    '<p>' + esc(d.message) + '</p>' +
    '<div class="panel" style="border-left:4px solid #b45309;margin-top:10px;"><div class="panel-body" style="font-size:13px;">' +
    'blocked：' + esc((d.jdSync || {}).reason || '京东侧未变更') + '</div></div>' +
    '<button class="btn btn-primary" style="margin-top:10px;" onclick="closeModal();renderPage()">知道了</button>');
}

async function dmpAssetAction(id, action) {
  if (action === 'delete' && !window.confirm('删除本地人群资产档案？京东 DMP 侧人群包不会被删除。')) return;
  const res = await autoPost('/api/legacy/dmp/asset', { action: action, id: id });
  const d = res.data || {};
  if (!res.ok || !d.success) {
    openModal('操作失败', '<div class="empty-hint">' + esc(d.message || ('HTTP ' + res.status)) + '</div>');
    return;
  }
  openModal('本地档案已更新',
    '<p>' + esc(d.message) + '</p>' +
    '<div class="panel" style="border-left:4px solid #b45309;margin-top:10px;"><div class="panel-body" style="font-size:13px;">' +
    'blocked：' + esc((d.jdSync || {}).reason || '京东侧未变更') + '</div></div>' +
    '<button class="btn btn-primary" style="margin-top:10px;" onclick="closeModal();renderPage()">刷新页面</button>');
}

async function dmpOpenDetail(id) {
  openDrawer('人群详情 · ' + id, '<div class="legacy-loading">加载中…</div>');
  let d;
  try {
    d = await api('/api/legacy/dmp/crowd?id=' + encodeURIComponent(id) +
      '&start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end));
  } catch (e) {
    openDrawer('人群详情 · ' + id, emptyBox('加载失败', esc(e.message)));
    return;
  }
  const t = d.totals || {};
  const asset = (window.__dmpAssets || []).find(a => String(a.jdCrowdId) === String(d.id));
  let body = '<div class="stat-row cols-2">' +
    statCard('消耗', money(t.cost), d.start + ' ~ ' + d.end) +
    statCard('ROI', roiText(t.roi), 'GMV ' + money(t.gmv)) +
    '</div>';
  if (asset) {
    body += '<p class="legacy-muted">本地资产：<strong>' + esc(asset.name) + '</strong>（' + esc(asset.category) + ' · ' +
      (asset.status === 'active' ? '启用' : '暂停') + ' · 覆盖量估算 ' + (asset.coverEstimate === null ? '—' : num(asset.coverEstimate)) + '）</p>';
  } else {
    body += '<p class="legacy-muted">该人群未绑定本地资产档案；可在页面「新建人群包」里填入京东人群 ID 后关联。</p>';
  }
  body += panel('消耗趋势', miniTrend(d.daily));
  body += '<div style="margin-top:12px;">' + panel('关联计划 / 单元', table([
    { key: 'campaignName', label: '计划' },
    { key: 'adgroupName', label: '单元' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
  ], d.placements || [], { emptyTitle: '没有投放明细' })) + '</div>';
  body += '<div style="margin-top:12px;">' + panel('溢价（dmplist.v2）', d.premiumCollected ? table([
    { key: 'campaigns', label: '计划数', num: true, render: r => num(r.campaigns) },
    { key: 'adgroups', label: '单元数', num: true, render: r => num(r.adgroups) },
    { key: 'premiumRate', label: '溢价率', num: true, render: r => r.premiumRate === null ? '—' : r.premiumRate + '%' },
    { key: 'direction', label: '方向', render: r => esc(r.direction || '—') }
  ], d.premium, {}) : emptyBox('溢价未采集', 'kuaiche.dmplist.v2 未采集到该人群溢价；执行 npm run collect:legacy -- --with-premium 补采。')) + '</div>';
  body += '<div style="margin-top:12px;">' + panel('分日消耗', table([
    { key: 'date', label: '日期' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
    { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) }
  ], d.daily || [], { emptyTitle: '没有日数据' })) + '</div>';
  body += '<p class="legacy-muted">' + esc(d.coverNote) + ' ' + esc(d.note) + '</p>';
  openDrawer('人群详情 · ' + id, body);
}

// ===================== SKU 创意（工具批 2） =====================

async function renderSku(seq) {
  $('content').innerHTML = '<div class="legacy-loading">加载中…</div>';
  const qs = '?start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end);
  let ov;
  let cr;
  let mp;
  let np;
  try {
    const [a, b, c, e] = await Promise.all([
      api('/api/legacy/sku/overview' + qs),
      api('/api/legacy/creatives' + qs + '&sort=cost&order=desc&page=' + (state.sku.creativePage || 1) + '&pageSize=12'),
      api('/api/legacy/sku-map' + qs),
      api('/api/legacy/sku/new-products' + qs + '&days=7')
    ]);
    ov = a; cr = b; mp = c; np = e;
  } catch (e) {
    if (seq === state.seq) $('content').innerHTML = pageHead('SKU创意管理', '创意维度（只读）', '') + errorBox('SKU加载失败', e);
    return;
  }
  if (seq !== state.seq) return;
  window.__skuNewRows = np.rows || [];
  const s = ov.creatives || {};
  const sk = ov.sku || {};
  const selected = Object.keys(state.sku.selected || {});
  let html = pageHead('SKU创意管理', '创意卡片 + 货号映射 · ' + ov.start + ' ~ ' + ov.end + '（' + ov.days + ' 天）',
    '<span class="legacy-chip">只读 + 预演</span>');
  html += '<div class="stat-row cols-4">' +
    statCard('创意数', num(s.count), '覆盖 ' + num(s.adgroups) + ' 个单元', 'var(--jd-red)') +
    statCard('创意消耗', money(s.cost), 'ad.query') +
    statCard('货号映射率', pct(sk.mapRate), num(sk.mapped) + ' / ' + num(sk.total) + ' 个 SKU' +
      (ov.localMap && ov.localMap.rows ? '（本地档案 ' + num(ov.localMap.rows) + ' 条）' : ''),
      sk.mapRate < 0.01 ? 'var(--jd-red)' : '') +
    statCard('上新识别（推断）', num((ov.newProducts || {}).count), '首次出现日口径 · 新品池未接入',
      (ov.newProducts || {}).count ? '' : '') +
    '</div>';
  if (ov.alert) {
    html += '<div class="panel" style="border-left:4px solid var(--jd-red);margin-bottom:12px;"><div class="panel-body" style="color:var(--jd-red);font-size:13px;">' +
      esc(ov.alert) + '</div></div>';
  }
  html += '<div class="legacy-toolbar">' +
    '<label>开始 <input type="date" class="search-input" value="' + esc(state.dc.start) + '" onchange="kcStart(this.value)"></label>' +
    '<label>结束 <input type="date" class="search-input" value="' + esc(state.dc.end) + '" onchange="kcEnd(this.value)"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="renderPage()">查询</button>' +
    (ov.channels || []).map(ch => '<span class="legacy-chip' + (ch.collected ? '' : ' gray') + '" style="cursor:pointer;" title="' +
      esc(ch.reason || '') + '" onclick="skuChannel(\'' + esc(ch.key) + '\',\'' + esc(ch.label) + '\',' + (ch.collected ? 'true' : 'false') + ',\'' + esc(ch.reason || '') + '\')">' +
      esc(ch.label) + (ch.collected ? '' : ' · 未采集') + '</span>').join('') +
    '<button class="btn btn-default btn-sm" onclick="skuOpenImport()">📥 导入货号映射</button>' +
    '<button class="btn btn-default btn-sm" onclick="skuExportMap()">📤 导出映射</button>' +
    '<button class="btn btn-default btn-sm" onclick="skuClearMap()">🧹 清除映射</button>' +
    '<button class="btn btn-default btn-sm" onclick="skuPushWecom()">💬 推送企微</button>' +
    '</div>';
  if (selected.length) {
    html += '<div class="legacy-toolbar" style="background:#fff7f6;border:1px solid #ffd6d2;border-radius:6px;padding:6px 10px;">' +
      '<strong>已选 ' + selected.length + ' 个创意</strong>' +
      '<button class="btn btn-default btn-sm" onclick="skuBatch(\'pause\')">批量暂停</button>' +
      '<button class="btn btn-default btn-sm" onclick="skuBatch(\'delete\')">批量删除</button>' +
      '<button class="btn btn-default btn-sm" onclick="skuClear()">清空选择</button></div>';
  }
  const cards = (cr.rows || []).map(r => {
    const on = !!state.sku.selected[r.id];
    const img = r.imgUrl
      ? '<div class="creative-thumb" style="height:120px;border-radius:6px;background:#fafafa;overflow:hidden;">' +
        '<img src="/api/img?src=' + encodeURIComponent(r.imgUrl) + '" alt="" loading="lazy" style="width:100%;height:120px;object-fit:cover;"' +
        ' onerror="this.onerror=null;this.src=\'/api/img?src=\'"></div>'
      : '<div style="height:120px;border-radius:6px;background:#fafafa;display:flex;align-items:center;justify-content:center;color:#bbb;">无图</div>';
    return '<div class="stat-card" style="min-width:220px;cursor:pointer;" onclick="skuOpenCreative(\'' + esc(r.id) + '\')">' + img +
      '<label style="display:flex;gap:6px;align-items:center;margin-top:8px;font-size:12px;color:#666;" onclick="event.stopPropagation();">' +
      '<input type="checkbox" ' + (on ? 'checked' : '') + ' onchange="skuToggle(\'' + esc(r.id) + '\')"> 选择</label>' +
      '<div class="s-label" style="margin-top:6px;">' + esc(r.name) + '</div>' +
      '<div class="s-change">' + esc(r.campaignName || '') + ' / ' + esc(r.adgroupName || '') + '</div>' +
      '<div class="s-value" style="font-size:16px;">' + money(r.cost) + '</div>' +
      '<div class="s-change">ROI ' + roiText(r.roi) + ' · CPC ' + cpcText(r.cpc) + ' · 点击 ' + num(r.clicks) + '</div></div>';
  }).join('');
  const crPage = cr.page || 1;
  const crPages = cr.totalPages || 1;
  const crTotal = (cr.summary && cr.summary.creatives) || 0;
  html += panel('🎨 创意卡片（' + num(s.count) + ' 个创意，按消耗排序）',
    (cards ? '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;">' + cards + '</div>'
      : '<div class="empty-hint legacy-empty"><h3>当前区间没有创意数据</h3><p>先执行 npm run collect:legacy 采集该区间。</p></div>') +
    '<div class="legacy-toolbar" style="justify-content:flex-end;margin-top:12px;">' +
    '<span class="legacy-muted">第 ' + crPage + ' / ' + crPages + ' 页 · 本页 ' + num((cr.rows || []).length) + ' / 共 ' + num(crTotal) + ' 个创意</span>' +
    '<button class="btn btn-default btn-sm" onclick="skuCreativePage(' + (crPage - 1) + ')"' + (crPage <= 1 ? ' disabled' : '') + '>上一页</button>' +
    '<button class="btn btn-default btn-sm" onclick="skuCreativePage(' + (crPage + 1) + ')"' + (crPage >= crPages ? ' disabled' : '') + '>下一页</button>' +
    '</div>');

  html += '<div style="margin-top:16px;">' + panel('🆕 上新识别（' + num(np.total) + '，推断口径）', table([
    { key: 'skuId', label: 'SKU' },
    { key: 'name', label: '商品名' },
    { key: 'firstSeen', label: '首次出现' },
    { key: 'days', label: '有消耗天数', num: true, render: r => num(r.days) },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) }
  ], (np.rows || []).slice(0, 20), {
    emptyTitle: '区间内没有新出现的 SKU',
    emptyDesc: '按 SKU 日表首次出现日推断；官方新品池未接入。'
  }) + '<p class="legacy-muted" style="margin-top:8px;">' + esc(np.note) + ' ' + esc(np.nameList.reason) + '</p>') + '</div>';

  html += '<div style="margin-top:16px;">' + panel('🧾 货号映射（' + num(mp.total) + '）· 映射率 ' + pct(sk.mapRate) +
    (mp.localTotal ? ' · 本地档案 ' + num(mp.localTotal) : ''),
    table([
      { key: 'skuId', label: 'SKU / 货号' },
      { key: 'name', label: '商品名' },
      { key: 'code', label: '货号', render: r => r.code ? esc(r.code) : '<span style="color:#b45309;">未导入</span>' },
      { key: 'category', label: '三级类目' },
      { key: 'brand', label: '品牌' },
      { key: 'deliveries', label: '定向数', num: true, render: r => num(r.deliveries) },
      { key: 'campaigns', label: '关联计划', num: true, render: r => num(r.campaigns) },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'source', label: '来源', render: r => r.source === 'local' ? '本地档案' : (r.source === 'delivery+local' ? '定向+本地' : '商品定向') }
    ], mp.rows, {
      emptyTitle: '没有可用的货号映射',
      emptyDesc: '可点「导入货号映射」粘贴 CSV（SKU,货号,三级类目,品牌,名称）；本地档案不写京东后台。',
      rowAttr: r => 'class="dc-acc-row" onclick="skuOpenDetail(\'' + esc(r.skuId) + '\')" title="点击查看 SKU 详情"'
    })) + '</div>';
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(ov.note) + '<br>' + esc(cr.note) + '<br>' + esc(mp.note) + '</p>';
  $('content').innerHTML = html;
}

function skuToggle(id) {
  if (!state.sku.selected) state.sku.selected = {};
  if (state.sku.selected[id]) delete state.sku.selected[id];
  else state.sku.selected[id] = true;
  renderPage();
}
function skuClear() { state.sku.selected = {}; renderPage(); }
function skuCreativePage(n) {
  if (n < 1) return;
  state.sku.creativePage = n;
  renderPage();
}

function skuChannel(key, label, collected, reason) {
  if (collected) { renderPage(); return; }
  openModal('渠道 · ' + label, '<div class="panel" style="border-left:4px solid var(--jd-red);"><div class="panel-body" style="color:var(--jd-red);font-size:13px;">' +
    'blocked：' + esc(reason || '该渠道未采集') + '</div></div>' +
    '<p class="legacy-muted">SKU 页当前只有搜索快车创意/商品数据；不展示未采集渠道的模拟数据。</p>');
}

async function skuBatch(action) {
  const ids = Object.keys(state.sku.selected || {});
  if (!ids.length) { openModal('批量操作', '请先勾选创意'); return; }
  const res = await autoPost('/api/legacy/sku/bulk-preview', { action: action, ids: ids });
  const d = res.data || {};
  if (!res.ok) { openModal('批量预演失败', esc(d.message || ('HTTP ' + res.status))); return; }
  let html = '<div class="panel" style="border-left:4px solid var(--jd-red);margin-bottom:12px;"><div class="panel-body" style="color:var(--jd-red);font-size:13px;">' +
    'blocked：' + esc(d.reason) + '</div></div>';
  if (d.guarded) {
    html += '<div class="panel" style="margin-bottom:12px;"><div class="panel-body" style="font-size:13px;">' + guardLine(d.guarded) + '</div></div>';
  }
  html += table([
    { key: 'id', label: '创意 ID' },
    { key: 'readable', label: '变更' },
    { key: 'blocked', label: '状态', render: () => '<span style="color:var(--jd-red);">blocked</span>' },
    { key: 'reason', label: '原因' }
  ], d.rows || [], {});
  html += '<p class="legacy-muted" style="margin-top:10px;">' + esc(d.note) + '</p>';
  openModal(action === 'delete' ? '批量删除预演' : '批量暂停预演', html);
}

async function skuOpenDetail(skuId) {
  openDrawer('SKU 详情 · ' + skuId, '<div class="legacy-loading">加载中…</div>');
  let d;
  try {
    d = await api('/api/legacy/sku/detail?skuId=' + encodeURIComponent(skuId) +
      '&start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end));
  } catch (e) {
    openDrawer('SKU 详情 · ' + skuId, emptyBox('加载失败', esc(e.message)));
    return;
  }
  const m = d.metrics || {};
  let body = '<div class="stat-row cols-2">' +
    statCard('消耗', d.metrics ? money(m.cost) : '—', d.name || '') +
    statCard('ROI', d.metrics ? roiText(m.roi) : '—', d.metrics ? 'GMV ' + money(m.gmv) : '') +
    '</div>';
  body += '<p>品类：<strong' + (d.mapped ? '' : ' style="color:var(--jd-red);"') + '>' + esc(d.category || '未映射品类') + '</strong>' +
    (d.mapped ? '' : '（货号映射未配置，显示红色提示）') + '</p>';
  body += panel('商品定向', d.delivery ? table([
    { key: 'category', label: '三级类目' },
    { key: 'brand', label: '品牌' },
    { key: 'deliveries', label: '定向数', num: true, render: r => num(r.deliveries) },
    { key: 'campaigns', label: '关联计划', num: true, render: r => num(r.campaigns) },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) }
  ], [d.delivery], {}) : emptyBox('没有商品定向记录', '该 SKU 未出现在 skuDelivery.query 明细中。'));
  body += '<div style="margin-top:12px;">' + panel('关联创意', table([
    { key: 'name', label: '创意' },
    { key: 'campaignName', label: '计划' },
    { key: 'adgroupName', label: '单元' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) }
  ], d.creatives || [], { emptyTitle: '没有匹配到创意（创意名不含该 SKU ID）' })) + '</div>';
  body += '<p class="legacy-muted">' + esc(d.note) + '</p>';
  openDrawer('SKU 详情 · ' + skuId, body);
}

function skuOpenCreative(id) {
  if (!id) return;
  openModal('创意详情 · ' + id, '<p class="legacy-muted">创意 ID：' + esc(id) + '</p>' +
    '<p>创意素材接口已下线，图片可能为空。暂停创意（kc.ad.updateStatus.v2）未进入写回白名单，删除（deleteByMaterialId）服务端硬拒绝；勾选后可点批量暂停/删除查看 blocked 原因。</p>');
}

function skuOpenImport() {
  openModal('导入货号映射（本地档案）',
    '<p class="legacy-muted">CSV 列：SKU,货号,三级类目,品牌,名称（首行可为表头）。导入只写看板数据库，不写京东后台。</p>' +
    '<input type="file" id="skuMapFile" accept=".csv,.txt" onchange="skuMapFileChange(this)" style="margin-bottom:8px;">' +
    '<textarea id="skuMapCsv" rows="8" style="width:100%;" placeholder="SKU,货号,三级类目,品牌,名称&#10;100012043978,TTSPD40000,女装/羽绒服,品牌X,羽绒服 A"></textarea>' +
    '<div style="margin-top:10px;"><button class="btn btn-primary" onclick="skuSubmitImport()">导入</button></div>');
}

function skuMapFileChange(input) {
  const f = input && input.files && input.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = function () {
    const ta = $('skuMapCsv');
    if (ta) ta.value = String(reader.result || '');
  };
  reader.readAsText(f, 'utf-8');
}

async function skuSubmitImport() {
  const csv = (($('skuMapCsv') || {}).value || '').trim();
  if (!csv) { openModal('导入货号映射', '请先粘贴 CSV 或选择文件'); return; }
  const res = await autoPost('/api/legacy/sku/map', { action: 'import', csv: csv });
  const d = res.data || {};
  if (!res.ok || !d.success) { openModal('导入失败', esc(d.message || ('HTTP ' + res.status))); return; }
  openModal('导入完成', '<p>' + esc(d.message) + '</p><p class="legacy-muted">当前本地映射共 ' + num(d.total) + ' 条。</p>' +
    '<button class="btn btn-primary" style="margin-top:10px;" onclick="closeModal();renderPage()">刷新页面</button>');
}

function skuExportMap() {
  window.open('/api/legacy/sku/map/export', '_blank');
}

async function skuClearMap() {
  if (!window.confirm('清空本地货号映射？只删看板数据库里的档案，不影响京东后台。')) return;
  const res = await autoPost('/api/legacy/sku/map', { action: 'clear' });
  const d = res.data || {};
  if (!res.ok || !d.success) { openModal('清除失败', esc(d.message || ('HTTP ' + res.status))); return; }
  openModal('已清空', '<p>' + esc(d.message) + '</p>' +
    '<button class="btn btn-primary" style="margin-top:10px;" onclick="closeModal();renderPage()">刷新页面</button>');
}

async function skuPushWecom() {
  let ids = Object.keys(state.sku.selected || {});
  if (!ids.length) ids = (window.__skuNewRows || []).slice(0, 10).map(r => r.skuId);
  if (!ids.length) { openModal('推送企微', '没有可推送的 SKU：先勾选创意或确保区间内有上新 SKU。'); return; }
  const res = await autoPost('/api/legacy/sku/wecom', {
    kind: 'new-sku', skuIds: ids, start: state.dc.start, end: state.dc.end
  });
  const d = res.data || {};
  if (!res.ok) { openModal('推送企微失败', esc(d.message || ('HTTP ' + res.status))); return; }
  let html = '<div class="panel" style="border-left:4px solid ' + (d.blocked ? 'var(--jd-red)' : '#15803d') + ';margin-bottom:12px;">' +
    '<div class="panel-body" style="font-size:13px;color:' + (d.blocked ? 'var(--jd-red)' : '#15803d') + ';">' +
    (d.blocked ? 'blocked：' : '') + esc(d.message) + '</div></div>';
  html += '<div class="panel"><div class="panel-body"><h4 style="margin:0 0 8px;">' + esc(d.card.title) + '</h4>' +
    (d.card.range ? '<p class="legacy-muted">区间：' + esc(d.card.range) + '</p>' : '') +
    '<ul style="margin:0;padding-left:18px;">' + (d.card.lines || []).map(x => '<li>' + esc(x) + '</li>').join('') + '</ul></div></div>';
  html += '<p class="legacy-muted" style="margin-top:10px;">本地记录：' + esc((d.record || {}).id || '—') +
    '；历史 ' + num((d.history || []).length) + ' 条。' + (d.webhookConfigured ? '' : ' 配置 DASH_WECOM_WEBHOOK 后才具备外发条件。') + '</p>';
  openModal('企微提醒卡片（未外发）', html);
}


// ===================== 批 3：自动调整中心（只读态） =====================

function autoJump(id) {
  const el = $(id);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function autoKind(k) { state.auto.kind = k; state.auto.page = 1; state.auto.selected = {}; renderPage(); }
function autoStatus(v) { state.auto.status = v; state.auto.page = 1; state.auto.selected = {}; renderPage(); }
function autoSearch() {
  const el = $('autoSearch');
  state.auto.search = el ? el.value.trim() : '';
  state.auto.page = 1;
  state.auto.selected = {};
  renderPage();
}
function autoSort(f) {
  if (state.auto.sort === f) state.auto.order = state.auto.order === 'desc' ? 'asc' : 'desc';
  else { state.auto.sort = f; state.auto.order = f === 'priority' ? 'asc' : 'desc'; }
  renderPage();
}
function autoPage(p) {
  if (p < 1) return;
  state.auto.page = p;
  state.auto.selected = {};
  renderPage();
}
function autoReset() {
  state.auto = { kind: 'all', status: 'all', search: '', sort: 'priority', order: 'asc', page: 1, selected: {} };
  renderPage();
}
function autoToggle(id, checked) {
  if (checked) state.auto.selected[id] = true;
  else delete state.auto.selected[id];
  autoSelCount();
}
function autoToggleAt(i, checked) {
  const r = (window.__autoRowsList || [])[i];
  if (!r) return;
  autoToggle(r.id, checked);
}
function autoToggleAll(checked) {
  const rows = window.__autoRows || {};
  Object.keys(rows).forEach(id => {
    if (checked) state.auto.selected[id] = true;
    else delete state.auto.selected[id];
  });
  document.querySelectorAll('.auto-ck').forEach(ck => { ck.checked = checked; });
  autoSelCount();
}
function autoSelCount() {
  const el = $('autoSelCount');
  if (el) el.textContent = Object.keys(state.auto.selected).length;
}
function autoRisk(r) {
  const map = { high: ['高风险', 'var(--jd-red)'], medium: ['中风险', '#b45309'], low: ['低风险', 'var(--text-secondary)'] };
  const m = map[r.risk] || map.low;
  return '<span style="color:' + m[1] + ';font-weight:600">' + m[0] + '</span>';
}
function autoStatusHtml(r) {
  if (r.decision === 'rejected') return '<span style="color:var(--text-light)">已驳回</span>';
  if (r.decision === 'edited') return '<span style="color:#b45309">已编辑</span>';
  const map = {
    pending: ['待处理', 'var(--text-secondary)'],
    blocked: ['护栏拦截', 'var(--jd-red)'],
    previewed: ['已预演', 'var(--info, #1890ff)'],
    ignored: ['已忽略', 'var(--text-light)']
  };
  const m = map[r.status] || map.pending;
  return '<span style="color:' + m[1] + '">' + m[0] + '</span>';
}
function autoCellValue(r, v) {
  if (v === null || v === undefined || v === '') return '—';
  const unit = r.valueUnit === '元' ? '¥' : '';
  const suffix = r.valueUnit && r.valueUnit !== '元' ? r.valueUnit : '';
  return unit + Number(v).toFixed(2) + suffix;
}
function autoDeltaHtml(r) {
  if (r.deltaPct === null || r.deltaPct === undefined) return '<span style="color:var(--text-light)">—</span>';
  const v = Number(r.deltaPct);
  return '<span style="color:' + (v > 0 ? 'var(--jd-red)' : 'var(--success)') + ';font-weight:600">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';
}
function autoGuardHtml(r) {
  const g = r.guard || {};
  if (g.ok) return '<span style="color:var(--success)">✓ 通过</span>';
  return '<span style="color:var(--jd-red)" title="' + esc(g.reason || '') + '">🚫 ' + esc(g.reason || '拦截') + '</span>';
}
function autoBar(label, used, max, unitText) {
  const pctv = max > 0 ? Math.min(100, Math.max(0, used / max * 100)) : 0;
  const cls = pctv >= 90 ? 'is-danger' : (pctv >= 60 ? 'is-warn' : '');
  return '<div class="auto-bar-row"><div class="auto-bar-label"><span>' + esc(label) + '</span><b>' +
    num(used) + ' / ' + num(max) + (unitText || '') + '</b></div>' +
    '<div class="auto-bar"><div class="auto-bar-fill ' + cls + '" style="width:' + pctv.toFixed(1) + '%"></div></div></div>';
}

// ===================== 批 4：写回四层开关 / 建议编辑 / 预演 / 确认写入 =====================

function autoCapability(kind) {
  return ({ keyword: 'keyword', budget: 'budget', crowd: 'dmp_price', planPause: 'pause' })[kind] || null;
}

function autoWritePanel(w) {
  if (!w) return panel('🔐 写回开关', '<div class="empty-hint">写回状态不可用。</div>');
  const caps = w.capabilities || [];
  const capChips = caps.map(c =>
    '<span class="legacy-chip ' + (c.enabled ? '' : 'gray') + '">' + esc(c.label) + ' · ' + (c.enabled ? '开' : '关') + '</span>').join(' ');
  const stats = w.auditStats || {};
  const blocked = w.writeEnabled && w.capabilityEnabled;
  return panel('🔐 写回开关（四层，默认全关）',
    '<div class="stat-row cols-4">' +
    statCard('L1 全局', w.writeEnabled ? '开' : '关', 'JZT_WRITE_ENABLED=' + esc((w.globalSwitch && w.globalSwitch.value) || '0'), w.writeEnabled ? 'var(--success)' : 'var(--jd-red)') +
    statCard('L2 能力', w.capabilityEnabled ? '部分开' : '全关', caps.filter(c => c.enabled).length + ' / ' + caps.length + ' 项开启') +
    statCard('L3 请求', 'dryRun 默认开', '仅显式 dryRun:false 才真写') +
    statCard('L4 确认', 'token 24 小时', '一次性，用后即废') +
    '</div>' +
    '<div class="legacy-toolbar" style="gap:6px;margin-top:10px">' + capChips + '</div>' +
    '<div class="auto-note" style="margin-top:10px;' + (blocked ? '' : 'border-left-color:var(--jd-red)') + '">' +
    (blocked
      ? '真实写入入口已解锁；仍需先在清单里预演，拿到一次性 token 才能确认写入。'
      : '真实写入入口不可用：' + (!w.writeEnabled ? 'L1 全局开关关闭（JZT_WRITE_ENABLED=0）。' : 'L2 能力开关全关（write_capability 全为 false）。') +
        ' 页面可编辑建议值、驳回、预演，但所有真实写请求会被服务端拒绝并落 write_audit。') +
    '</div>' +
    '<p class="legacy-muted" style="margin:10px 0 0">审计：总 ' + num(stats.total) + ' · 拒绝 ' + num(stats.rejected) +
    ' · 预演 ' + num(stats.preview) + ' · 幂等 ' + num(stats.idempotent) + ' · 已写 ' + num(stats.written) +
    ' · 写失败 ' + num(stats.write_failed) + '</p>' +
    '<p class="legacy-muted" style="margin:6px 0 0">服务端硬编码拒绝：' + (w.hardDeny || []).map(esc).join(' · ') + '</p>');
}

async function autoPost(url, body) {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    let j = null;
    try { j = await r.json(); } catch (e) { j = null; }
    return { ok: r.ok, status: r.status, data: j || {} };
  } catch (e) {
    return { ok: false, status: 0, data: { message: e.message } };
  }
}

function autoRound2(v) {
  return Math.round(Number(v) * 100) / 100;
}

function autoBuildWriteRequest(r, dryRun, token) {
  const cap = autoCapability(r.kind);
  if (!cap) {
    return {
      error: r.kind === 'creative'
        ? '创意删除（deleteByMaterialId）由服务端硬编码拒绝，连预演都不提供'
        : '该建议类型没有接入写回能力'
    };
  }
  const value = r.editedValue !== null && r.editedValue !== undefined ? r.editedValue : r.sug;
  const payload = r.payload || {};
  const planId = Number(r.planId || payload.campaignId || 0);
  const adGroupId = Number(payload.adgroupId || payload.adGroupId || 0);
  const crowdId = Number(payload.crowdId || 0);
  const keywordId = Number(payload.keywordId || 0);
  let method = '';
  let params = {};
  if (cap === 'keyword') {
    method = 'jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2';
    params = {
      param1: [{
        id: keywordId,
        adGroupId: adGroupId,
        campaignType: 2,
        keywordPrice: autoRound2(value),
        keywordMobilePrice: autoRound2(value)
      }],
      param2: { authType: '0' }
    };
  } else if (cap === 'budget') {
    method = 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatebudget.v2';
    params = {
      data: { id: planId, dayBudget: autoRound2(value) },
      system: { authType: '0' }
    };
  } else if (cap === 'dmp_price') {
    method = 'jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2';
    params = {
      param1: [{ adGroupId: adGroupId, adGroupPrice: autoRound2(value), ids: [crowdId] }],
      param2: { authType: '0' }
    };
  } else if (cap === 'pause') {
    method = 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatestatus.v2';
    params = {
      data: { campaignId: planId, status: 0 },
      system: { authType: '0' }
    };
  }
  return {
    body: {
      suggestionId: r.id,
      capability: cap,
      method,
      params,
      dryRun: dryRun !== false,
      token: token || undefined,
      source: 'automation-page'
    }
  };
}

function autoEditAt(i) {
  const r = (window.__autoRowsList || [])[i];
  if (!r) return;
  if (!autoCapability(r.kind)) {
    openModal('无法编辑建议值', '<div class="empty-hint legacy-empty"><h3>该类型没有可编辑的建议值</h3><p>' +
      esc(r.module) + ' 没有接入写回能力，只能查看或驳回。</p></div>');
    return;
  }
  const cur = r.editedValue !== null && r.editedValue !== undefined ? r.editedValue : r.sug;
  openModal('编辑建议值 · ' + r.module,
    '<form onsubmit="autoEditSave(event,' + i + ')">' +
    '<div style="font-size:12px;color:var(--text-secondary);line-height:1.9;margin-bottom:10px">' +
    '计划：' + esc(r.planName || '—') + '<br>对象：' + esc(r.object || '—') + '<br>' +
    '当前值：' + esc(autoCellValue(r, r.cur)) + ' · 原建议：' + esc(autoCellValue(r, r.sug)) + '</div>' +
    '<label style="display:block;margin-bottom:10px">建议值 <input id="autoEditValue" class="search-input" type="number" step="0.01" min="0.01" value="' +
    esc(cur === null || cur === undefined ? '' : cur) + '" style="width:180px"></label>' +
    '<label style="display:block;margin-bottom:12px">备注（可选） <input id="autoEditNote" class="search-input" type="text" maxlength="200" style="width:320px"></label>' +
    '<button type="submit" class="btn btn-primary btn-sm">保存建议值</button> ' +
    '<button type="button" class="btn btn-default btn-sm" onclick="closeModal()">取消</button>' +
    '<p class="legacy-muted" style="margin-top:10px">保存只更新本地建议值，不会调用任何京东写接口；真实写入仍需预演 + 一次性 token。</p>' +
    '</form>');
}

async function autoEditSave(e, i) {
  if (e) e.preventDefault();
  const r = (window.__autoRowsList || [])[i];
  if (!r) return;
  const input = $('autoEditValue');
  const noteInput = $('autoEditNote');
  const v = Number(input && input.value);
  if (!Number.isFinite(v) || v <= 0) {
    openModal('保存失败', '<div class="empty-hint">建议值必须是大于 0 的数字。</div>');
    return;
  }
  const res = await autoPost('/api/legacy/automation/suggestion-state', {
    id: r.id, action: 'edit', value: v, note: noteInput ? noteInput.value : ''
  });
  if (!res.ok || !res.data.success) {
    openModal('保存失败', '<div class="empty-hint">' + esc(res.data.message || ('HTTP ' + res.status)) + '</div>');
    return;
  }
  closeModal();
  renderPage();
}

async function autoRejectAt(i) {
  const r = (window.__autoRowsList || [])[i];
  if (!r) return;
  if (!window.confirm('驳回「' + (r.object || r.planName || r.module) + '」？驳回只更新本地状态，不删除原始建议。')) return;
  const res = await autoPost('/api/legacy/automation/suggestion-state', { id: r.id, action: 'reject', note: '页面驳回' });
  if (!res.ok || !res.data.success) {
    openModal('驳回失败', '<div class="empty-hint">' + esc(res.data.message || ('HTTP ' + res.status)) + '</div>');
    return;
  }
  delete state.auto.selected[r.id];
  renderPage();
}

async function autoRestoreAt(i) {
  const r = (window.__autoRowsList || [])[i];
  if (!r) return;
  const res = await autoPost('/api/legacy/automation/suggestion-state', { id: r.id, action: 'reset' });
  if (!res.ok || !res.data.success) {
    openModal('恢复失败', '<div class="empty-hint">' + esc(res.data.message || ('HTTP ' + res.status)) + '</div>');
    return;
  }
  renderPage();
}

async function autoPreview(ids) {
  const map = window.__autoRows || {};
  let list = [];
  if (ids && ids.length) list = ids.map(id => map[id]).filter(Boolean);
  else list = Object.keys(state.auto.selected).map(id => map[id]).filter(Boolean);
  if (!list.length) {
    openModal('预演 · 差异查看', '<div class="empty-hint legacy-empty"><h3>尚未勾选建议</h3>' +
      '<p>在「统一清单」勾选条目后点击「预演选中」。预演只读，不调用任何京东写接口。</p></div>');
    return;
  }
  window.__autoTokens = window.__autoTokens || {};
  const results = [];
  for (const r of list) {
    const req = autoBuildWriteRequest(r, true);
    if (req.error) {
      results.push({ r, status: 0, data: { success: false, rejected: true, layer: 'hardcode', message: req.error } });
      continue;
    }
    const res = await autoPost('/api/write/guarded', req.body);
    if (res.data && res.data.confirmToken) window.__autoTokens[r.id] = res.data.confirmToken;
    results.push({ r, status: res.status, data: res.data || {} });
  }
  const okCount = results.filter(x => x.data.success).length;
  const tokenCount = results.filter(x => x.data.confirmToken).length;
  const rejected = results.filter(x => !x.data.success).length;
  const rowsHtml = results.map(x => {
    const d = x.data || {};
    const ok = !!d.success;
    const diff = d.diff || {};
    const layer = d.layer ? '<div style="font-size:11px;color:var(--jd-red)">' + esc(d.layer) + ' · ' + esc(d.message || '拒绝') + '</div>' : '';
    const warn = (d.warnings || []).length ? '<div style="font-size:11px;color:#b45309">' + d.warnings.map(esc).join('；') + '</div>' : '';
    return '<tr><td>' + esc(x.r.icon || '') + ' ' + esc(x.r.module) + '<div style="font-size:11px;color:var(--text-secondary)">' + esc(x.r.object || '') + '</div></td>' +
      '<td>' + autoCellValue(x.r, x.r.cur) + ' → <strong>' + (x.r.editedValue != null ? autoCellValue(x.r, x.r.editedValue) : autoCellValue(x.r, x.r.sug)) + '</strong></td>' +
      '<td style="min-width:260px">' + esc(diff.readable || d.message || '—') + layer + warn + '</td>' +
      '<td>' + (ok ? '<span style="color:var(--success)">预演通过</span>' : '<span style="color:var(--jd-red)">拒绝</span>') +
      (d.confirmToken ? '<div style="font-size:11px;color:#1890ff">已生成 token</div>' : '') + '</td></tr>';
  }).join('');
  const tokenIds = results.filter(x => x.data.confirmToken).map(x => x.r.id);
  const button = tokenIds.length
    ? '<button class="btn btn-primary btn-sm" onclick="autoConfirm(' + JSON.stringify(tokenIds).replace(/"/g, '&quot;') + ')">确认写入（' + tokenIds.length + ' 条）</button>'
    : '';
  const body = '<div class="stat-row cols-4" style="margin-bottom:12px">' +
    statCard('预演条目', num(list.length), '服务端生成可读 diff') +
    statCard('预演通过', num(okCount), '未调用京东写接口') +
    statCard('可确认', num(tokenCount), '一次性 token · 24 小时') +
    statCard('拒绝', num(rejected), '硬编码 / 参数 / 开关拦截') +
    '</div>' +
    '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr><th>模块 / 对象</th><th>当前 → 建议</th><th>可读 diff / 拒绝原因</th><th>结果</th></tr></thead><tbody>' +
    rowsHtml + '</tbody></table></div>' +
    '<p class="legacy-muted" style="margin-top:12px">预演不写京东。' + (tokenIds.length ? '确认写入只在 L1 / L2 都开启且 token 校验通过时执行。' : '当前没有可用的确认 token：请先打开写回开关。') + '</p>' +
    (button ? '<div class="legacy-toolbar" style="justify-content:flex-end;margin-top:10px">' + button + '</div>' : '');
  openModal('预演 · 差异查看（' + list.length + ' 条）', body);
}

function autoPreviewAt(i) {
  const r = (window.__autoRowsList || [])[i];
  if (r) autoPreview([r.id]);
}

async function autoConfirm(ids) {
  const write = window.__autoWrite || {};
  if (!write.writeEnabled || !write.capabilityEnabled) {
    openModal('真实写入不可用', '<div class="empty-hint legacy-empty"><h3>写回开关未全部打开</h3><p>' +
      (!write.writeEnabled ? 'L1 全局开关关闭（JZT_WRITE_ENABLED=0）。' : 'L2 能力开关全关。') +
      ' 服务端会直接拒绝所有真实写请求，请先在服务端打开对应开关。</p></div>');
    return;
  }
  const list = Array.isArray(ids) ? ids : Object.keys(state.auto.selected);
  const map = window.__autoRows || {};
  const tokens = window.__autoTokens || {};
  const targets = list.map(id => ({ id, r: map[id], token: tokens[id] })).filter(x => x.r);
  if (!targets.length) {
    openModal('真实写入不可用', '<div class="empty-hint">没有可写入的条目。请先勾选并预演。</div>');
    return;
  }
  const noToken = targets.filter(x => !x.token);
  if (noToken.length) {
    openModal('缺少确认 token', '<div class="empty-hint legacy-empty"><h3>有 ' + noToken.length + ' 条还没有 token</h3>' +
      '<p>请先对选中条目执行「预演」，拿到一次性 token 后再确认写入。</p></div>');
    return;
  }
  if (!window.confirm('将真实写入京东后台 ' + targets.length + ' 条（不可撤销）：\n' +
    targets.slice(0, 8).map(x => '- ' + (x.r.module || '') + ' · ' + (x.r.object || x.r.planName || '')).join('\n') +
    (targets.length > 8 ? '\n…' : '') + '\n\n确认继续？')) return;
  const results = [];
  for (const x of targets) {
    const req = autoBuildWriteRequest(x.r, false, x.token);
    if (req.error) { results.push({ r: x.r, status: 0, data: { success: false, message: req.error } }); continue; }
    const res = await autoPost('/api/write/guarded', req.body);
    if (res.data && res.data.success) {
      delete (window.__autoTokens || {})[x.r.id];
      delete state.auto.selected[x.r.id];
    }
    results.push({ r: x.r, status: res.status, data: res.data || {} });
  }
  const ok = results.filter(x => x.data.success).length;
  const fail = results.length - ok;
  const rowsHtml = results.map(x => {
    const d = x.data || {};
    const good = !!d.success && !d.idempotent;
    const idem = !!d.idempotent;
    return '<tr><td>' + esc(x.r.icon || '') + ' ' + esc(x.r.module) + '<div style="font-size:11px;color:var(--text-secondary)">' + esc(x.r.object || '') + '</div></td>' +
      '<td>' + (good ? '<span style="color:var(--success)">已写入</span>' : idem ? '<span style="color:#1890ff">幂等跳过</span>' : '<span style="color:var(--jd-red)">失败</span>') +
      '<div style="font-size:11px">' + esc(d.message || '') + '</div></td>' +
      '<td style="font-size:11px">审计 ' + esc(d.auditId || '—') +
      (d.readbackOk === true ? '<div style="color:var(--success)">回读已变化</div>' : d.readbackOk === false ? '<div style="color:#b45309">回读未变化</div>' : '') +
      ((d.warnings || []).length ? '<div style="color:#b45309">' + d.warnings.map(esc).join('；') + '</div>' : '') + '</td></tr>';
  }).join('');
  renderPage();
  openModal('确认写入结果（成功 ' + ok + ' · 失败 ' + fail + '）',
    '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr><th>模块 / 对象</th><th>结果</th><th>审计 / 回读</th></tr></thead><tbody>' +
    rowsHtml + '</tbody></table></div>' +
    '<p class="legacy-muted" style="margin-top:12px">全部写回记录已落 write_audit；真实写前有快照、写后有回读比对（页面未提供回读方法时会记录建议值快照并给出提示）。</p>');
}

async function renderAutomation(seq) {
  const a = state.auto;
  const qs = '?kind=' + encodeURIComponent(a.kind) + '&status=' + encodeURIComponent(a.status) +
    '&search=' + encodeURIComponent(a.search) + '&sort=' + encodeURIComponent(a.sort) +
    '&order=' + encodeURIComponent(a.order) + '&page=' + a.page + '&pageSize=50';
  let ov, sug, arb, guard, rules, budget, attr, llm, write;
  try {
    [ov, sug, arb, guard, rules, budget, attr, llm, write] = await Promise.all([
      api('/api/legacy/automation/overview'),
      api('/api/legacy/automation/suggestions' + qs),
      api('/api/legacy/automation/arbitration'),
      api('/api/legacy/automation/guardrails'),
      api('/api/legacy/automation/rules'),
      api('/api/legacy/automation/budget'),
      api('/api/legacy/automation/attribution'),
      api('/api/legacy/automation/llm'),
      api('/api/write/status')
    ]);
  } catch (e) {
    if (seq === state.seq) {
      $('content').innerHTML = pageHead('自动调整中心', '只读态 · 服务端规则生成清单', '') + errorBox('自动调整中心加载失败', e);
    }
    return;
  }
  if (seq !== state.seq) return;
  window.__autoWrite = write;

  const subnav = [
    ['sec-overview', '◎ 数据总览'], ['sec-list', '① 统一清单'], ['sec-arb', '② 决策仲裁'],
    ['sec-guard', '③ 护栏状态'], ['sec-rule', '④ 规则健康度'], ['sec-budget', '⑤ 预算节奏'],
    ['sec-attrib', '⑥ 效果复盘']
  ].map(x => '<a onclick="autoJump(\'' + x[0] + '\')">' + esc(x[1]) + '</a>').join('');

  const writeOn = !!(write && write.writeEnabled);
  const capOn = !!(write && write.capabilityEnabled);
  let head = pageHead('自动调整中心', '服务端规则生成清单并落库 · 写回四层开关默认全关 · 仅预演与一次性 token 确认',
    '<span class="legacy-chip ' + (writeOn ? '' : 'gray') + '">L1 全局 ' + (writeOn ? '开' : '关') + '</span> ' +
    '<span class="legacy-chip ' + (capOn ? '' : 'gray') + '">L2 能力 ' + (capOn ? '部分开' : '全关') + '</span> ' +
    '<span class="legacy-chip gray">L3 dryRun 默认开</span> <span class="legacy-chip gray">L4 token 24h</span>');
  head += '<nav class="auto-subnav">' + subnav + '</nav>';
  head += '<div class="legacy-toolbar" style="margin:10px 0;gap:6px;">' +
    '<button class="btn btn-default btn-sm" onclick="autoGuardModal()">⚙️ 护栏设置</button>' +
    '<button class="btn btn-default btn-sm" onclick="autoUploadModal()">📤 上传向导</button>' +
    '<button class="btn btn-default btn-sm" onclick="autoScanDirectory()">📁 目录扫描</button>' +
    '<button class="btn btn-default btn-sm" onclick="autoStrategyModal()">🧩 创建策略</button>' +
    '<button class="btn btn-primary btn-sm" onclick="autoScanNow()">🔄 立即扫描</button>' +
    '<button class="btn btn-default btn-sm" onclick="autoAudit()">🧾 审计日志</button>' +
    '<span class="legacy-muted">护栏/导入/策略只改本地库；写回仍走 /api/write/guarded</span></div>';

  if (ov.empty) {
    head += '<div id="sec-overview" class="auto-section">' +
      emptyBox('尚未生成清单', esc(ov.message) +
        '<br><br>生成命令：<code>npm run automation:scan -- --start=2026-12-01 --end=2026-12-15 --baseline-start=2026-11-01 --baseline-end=2026-11-15</code>' +
        '<br>定时任务同样只产出清单，不调用任何京选通写接口。') + '</div>' +
      '<div class="auto-section">' + autoWritePanel(write) + '</div>' +
      '<div class="auto-section">' + panel('🧠 LLM 诊断', autoLlmHtml(llm)) + '</div>';
    $('content').innerHTML = head;
    return;
  }

  const run = ov.run;
  const counts = ov.counts || {};
  const pacing = ov.pacing || {};
  const g = ov.guard || {};
  window.__autoGuard = g;
  const guardUsage = guard.usage || {};

  // ---------- 数据总览 ----------
  const overviewHtml = '<div id="sec-overview" class="auto-section">' +
    '<div class="stat-row cols-4">' +
    statCard('待处理建议', num(counts.pending), '已按仲裁合并后', 'var(--jd-red)') +
    statCard('规则命中', num(ov.rules && ov.rules.hit) + ' / ' + num(ov.rules && ov.rules.total), '命中规则数 / 规则总数') +
    statCard('预算节奏', '放量 ' + num(pacing.up) + ' · 衰退 ' + num(pacing.down), '净调整 ' + money(pacing.netTotal)) +
    statCard('护栏拦截', num(counts.blocked), '幅度 / 预算影响 / 缺 ID', counts.blocked ? 'var(--jd-red)' : 'var(--success)') +
    '</div>' +
    '<div class="stat-row cols-4">' +
    statCard('清单总数', num(counts.total), '含被合并 ' + num(counts.merged) + ' 条') +
    statCard('仲裁分组', num(arb.summary && arb.summary.groups), '冲突 ' + num(arb.summary && arb.summary.conflicts)) +
    statCard('区间', esc(run.periodStart) + ' ~ ' + esc(run.periodEnd), '基线 ' + esc(run.baselineStart || '—') + ' ~ ' + esc(run.baselineEnd || '—')) +
    statCard('生成时间', esc(String(run.generatedAt || '').replace('T', ' ')), '运行 ' + esc(run.runId)) +
    '</div>' +
    panel('🧭 本轮说明', '<p class="legacy-muted" style="line-height:1.9;margin:0;">' +
      '清单由服务端规则引擎基于本地真实事实表生成并落库（运行 <code>' + esc(run.runId) + '</code>）；状态存在数据库，不再使用 localStorage。' +
      '写回默认全关：页面可编辑建议值、驳回、预演；只有 L1 全局开关、L2 能力开关都打开，且用预演生成的一次性 token 确认后，服务端才会真实写入。' +
      '<br>空态类型：' + (ov.emptyKinds && ov.emptyKinds.length
        ? ov.emptyKinds.map(x => '<span class="legacy-chip gray" style="margin-right:6px">' + esc(x.label) + '</span>').join('')
        : '无') + '</p>') +
    '</div>';

  // ---------- 统一清单 ----------
  const kindChips = (sug.kinds || []).map(k => {
    const on = a.kind === k.kind;
    return '<span class="legacy-chip ' + (on ? '' : 'gray') + '" style="cursor:pointer" onclick="autoKind(\'' + esc(k.kind) + '\')">' +
      esc(k.label) + ' (' + num(k.count) + (k.blocked ? ' · 拦截 ' + num(k.blocked) : '') + ')</span>';
  }).join('');
  const allChip = '<span class="legacy-chip ' + (a.kind === 'all' ? '' : 'gray') + '" style="cursor:pointer" onclick="autoKind(\'all\')">全部 (' + num(sug.counts && sug.counts.total) + ')</span>';
  const sortChipsHtml = sortChips([['priority', '优先级'], ['delta', '变化幅度'], ['plan', '计划']], a.sort, 'autoSort');
  const rows = sug.rows || [];
  window.__autoRows = {};
  window.__autoRowsList = rows;
  rows.forEach(r => { window.__autoRows[r.id] = r; });
  const listRows = rows.length ? rows.map((r, idx) => {
    const checked = !!state.auto.selected[r.id];
    const rejected = r.decision === 'rejected';
    const edited = r.editedValue !== null && r.editedValue !== undefined;
    const shownSug = edited ? r.editedValue : r.sug;
    const writable = !!autoCapability(r.kind);
    return '<tr' + (rejected ? ' style="opacity:.62"' : '') + '>' +
      '<td><input type="checkbox" class="auto-ck" ' + (checked ? 'checked' : '') + ' onchange="autoToggleAt(' + idx + ',this.checked)" ' + (r.status === 'blocked' || rejected ? 'disabled' : '') + '></td>' +
      '<td><div style="font-weight:600;white-space:nowrap">' + esc(r.icon || '') + ' ' + esc(r.module) + '</div>' +
      '<div style="color:var(--text-secondary);font-size:11px">' + esc(r.source || '—') + '</div>' +
      (r.quality === 'proxy' ? '<div style="color:#b45309;font-size:11px">代理指标 · 仅预演</div>' : '') +
      (r.quality === 'relative' ? '<div style="color:#b45309;font-size:11px">相对调整 · 仅预演</div>' : '') +
      (r.conflict ? '<div style="color:var(--jd-red);font-size:11px">⚠️ ' + esc(r.conflict) + '</div>' : '') + '</td>' +
      '<td style="min-width:170px"><div>' + esc(r.object || '—') + '</div>' +
      '<div style="color:var(--text-secondary);font-size:11px">' + esc(r.planName || '') + (r.unit ? ' · ' + esc(r.unit) : '') + '</div>' +
      '<div style="color:var(--text-light);font-size:11px">' + esc(r.metricLabel || '') + '</div></td>' +
      '<td>' + autoCellValue(r, r.cur) + '</td>' +
      '<td><strong>' + (shownSug === null || shownSug === undefined ? esc(r.actionLabel || '—') : autoCellValue(r, shownSug)) + '</strong>' +
      (edited ? '<div style="color:#b45309;font-size:11px">已编辑（原建议 ' + autoCellValue(r, r.sug) + '）</div>' : '') +
      (r.sug !== null && r.sug !== undefined && r.actionLabel ? '<div style="color:var(--text-secondary);font-size:11px">' + esc(r.actionLabel) + '</div>' : '') + '</td>' +
      '<td>' + autoDeltaHtml(r) + '</td>' +
      '<td>' + autoStatusHtml(r) + '<div style="margin-top:2px">' + autoRisk(r) + '</div></td>' +
      '<td>' + autoGuardHtml(r) + '</td>' +
      '<td style="min-width:230px;max-width:340px"><div style="font-weight:600;font-size:12px">' + esc(r.rule || '—') + '</div>' +
      '<div title="' + esc(r.reason || '') + '" style="font-size:11px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(r.reason || '') + '</div></td>' +
      '<td style="min-width:132px"><div style="display:flex;gap:4px;flex-wrap:wrap">' +
      '<button class="btn btn-default btn-sm" onclick="autoPreviewAt(' + idx + ')">预演</button>' +
      '<button class="btn btn-default btn-sm" onclick="autoEditAt(' + idx + ')" ' + (writable && !rejected ? '' : 'disabled title="该类型没有可编辑的建议值"') + '>编辑</button>' +
      (rejected
        ? '<button class="btn btn-default btn-sm" onclick="autoRestoreAt(' + idx + ')">恢复</button>'
        : '<button class="btn btn-default btn-sm" onclick="autoRejectAt(' + idx + ')">驳回</button>') +
      '</div></td></tr>';
  }).join('') : '<tr><td colspan="10" style="text-align:center;padding:32px;color:var(--text-secondary)">当前筛选下暂无建议。可切换类型或清空搜索条件。</td></tr>';

  const emptyKindHtml = (ov.emptyKinds || []).map(x =>
    '<div style="font-size:12px;color:var(--text-secondary);line-height:1.8"><b>' + esc(x.label) + '</b>：' + esc(x.reason) + '</div>').join('');

  const listHtml = '<div id="sec-list" class="auto-section">' +
    '<div class="legacy-toolbar">' +
    '<label>状态 <select class="search-input" onchange="autoStatus(this.value)">' +
    [['all', '全部状态'], ['pending', '待处理'], ['blocked', '护栏拦截'], ['edited', '已编辑'], ['rejected', '已驳回']].map(x =>
      '<option value="' + x[0] + '" ' + (a.status === x[0] ? 'selected' : '') + '>' + x[1] + '</option>').join('') +
    '</select></label>' +
    '<input class="search-input" id="autoSearch" placeholder="搜索计划 / 对象 / 规则" value="' + esc(a.search) + '" style="width:240px">' +
    '<button class="btn btn-default btn-sm" onclick="autoSearch()">搜索</button>' +
    '<button class="btn btn-default btn-sm" onclick="autoReset()">重置</button>' +
    '<button class="btn btn-primary btn-sm" onclick="renderPage()">重新加载</button>' +
    '<span class="legacy-muted">共 ' + num(sug.total) + ' 条 · 第 ' + sug.page + ' / ' + sug.totalPages + ' 页</span></div>' +
    '<div class="legacy-toolbar" style="gap:6px">' + allChip + kindChips + '</div>' +
    sortChipsHtml +
    panel('📋 统一建议清单（' + num(sug.total) + '）',
      '<div class="legacy-table-wrap"><table class="jd-table auto-table"><thead><tr>' +
      '<th style="width:34px"><input type="checkbox" onchange="autoToggleAll(this.checked)"></th>' +
      '<th style="min-width:150px">来源 / 模块</th><th>对象</th><th style="width:88px">当前</th>' +
      '<th style="width:110px">建议</th><th style="width:76px">变化</th><th style="width:86px">状态 / 风险</th>' +
      '<th style="min-width:140px">护栏</th><th>命中规则 / 理由</th><th style="width:70px">操作</th>' +
      '</tr></thead><tbody>' + listRows + '</tbody></table></div>' +
      '<div class="legacy-toolbar" style="justify-content:flex-end;margin-top:12px">' +
      '<span class="legacy-muted">已选 <b id="autoSelCount">' + Object.keys(state.auto.selected).length + '</b> 条</span>' +
      '<button class="btn btn-default btn-sm" onclick="autoPreview()">预演选中</button>' +
      '<button class="btn btn-primary btn-sm" onclick="autoConfirm()" ' +
      (writeOn && capOn ? '' : 'disabled title="写回开关未全部打开，真实写入不可用"') + '>确认写入选中</button>' +
      '<button class="btn btn-default btn-sm" onclick="autoPage(' + (sug.page - 1) + ')" ' + (sug.page <= 1 ? 'disabled' : '') + '>上一页</button>' +
      '<button class="btn btn-default btn-sm" onclick="autoPage(' + (sug.page + 1) + ')" ' + (sug.page >= sug.totalPages ? 'disabled' : '') + '>下一页</button></div>' +
      (emptyKindHtml ? '<div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border)">' +
        '<div class="legacy-muted" style="margin-bottom:4px">未生成条目的类型（空态说明）：</div>' + emptyKindHtml + '</div>' : '') +
      '<p class="legacy-muted" style="margin:10px 0 0">' +
      (writeOn && capOn
        ? '预演会在服务端生成可读 diff 与一次性 token（24 小时）；确认写入用 token 单条确认，30 分钟内重复提交幂等跳过。'
        : '写回开关未全部打开：可编辑建议值、驳回、预演，但「确认写入」不可用，所有真实写请求会被服务端拒绝并落审计。') +
      ' 创意删除 / 暂停计划默认不勾选；创意删除由服务端硬编码拒绝，连预演都不提供。</p>') +
    '</div>';

  // ---------- 决策仲裁 ----------
  const arbRows = (arb.groups || []).map(gp => {
    const win = gp.items.find(x => !x.merged) || gp.items[0];
    const others = gp.items.filter(x => x !== win);
    const conflict = win.conflict && win.conflict.indexOf('决策冲突') === 0;
    return '<tr><td style="min-width:150px"><div style="font-weight:600">' + esc(win.planName || '—') + '</div>' +
      '<div style="color:var(--text-light);font-size:11px">' + esc(gp.key) + '</div></td>' +
      '<td>' + esc(win.icon || '') + ' ' + esc(win.module) + '</td>' +
      '<td>' + esc(win.object || '—') + '</td>' +
      '<td>' + (win.deltaPct == null ? esc(win.actionLabel || '—') : autoDeltaHtml(win)) + '</td>' +
      '<td>' + (conflict ? '<span style="color:var(--jd-red);font-weight:600">⚠️ 冲突 · 待人工确认</span>' : '<span style="color:var(--success)">同向合并</span>') + '</td>' +
      '<td style="min-width:220px;font-size:12px">' + esc(win.reason || '—') +
      (others.length ? '<div style="color:var(--text-secondary);font-size:11px">合并：' + others.map(x => esc(x.module)).join('、') + '</div>' : '') + '</td></tr>';
  }).join('');
  const arbHtml = '<div id="sec-arb" class="auto-section">' +
    panel('⚖️ 决策仲裁（' + num(arb.summary && arb.summary.groups) + ' 组）',
      '<p class="legacy-muted" style="margin:0 0 10px">优先级：' + (arb.priority || []).map(esc).join(' › ') + '。同计划条目先合并，方向冲突时保留高优先级并转为待人工确认。</p>' +
      (arbRows ? '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr><th>计划</th><th>保留动作</th><th>对象</th><th>变化</th><th>仲裁结论</th><th>依据</th></tr></thead><tbody>' + arbRows + '</tbody></table></div>'
        : '<div class="empty-hint legacy-empty"><h3>本轮没有需要合并的条目</h3><p>仲裁只处理同计划 / 同对象的重复或冲突建议；本轮无冲突。</p></div>')) +
    '</div>';

  // ---------- 护栏状态 ----------
  const guardBlocked = (guard.blocked || []).map(b =>
    '<div style="font-size:12px;line-height:1.9"><b>' + esc(b.label) + '</b>：' + num(b.count) + ' 条' +
    (b.reasons && b.reasons.length ? '（' + b.reasons.map(esc).join('；') + '）' : '') + '</div>').join('');
  const ampRows = (guard.amplitude || []).map(b =>
    '<div class="auto-bar-row"><div class="auto-bar-label"><span>' + esc(b.label) + '</span><b>' + num(b.count) + ' 条</b></div>' +
    '<div class="auto-bar"><div class="auto-bar-fill" style="width:' + Math.min(100, b.count / Math.max(1, sug.counts.total) * 100).toFixed(1) + '%"></div></div></div>').join('');
  const skipped = guardUsage.skipped || {};
  const guardHtml = '<div id="sec-guard" class="auto-section">' +
    '<div class="stat-row cols-4">' +
    statCard('单次幅度上限', pct(g.maxAdjustPct || 0), '超过即拦截') +
    statCard('单日累计上限', pct(g.maxDailyPct || 0), '同计划多轮累计') +
    statCard('冷却', num(g.cooldownMin) + ' 分钟', '同对象两次改动间隔') +
    statCard('单日写回配额', num(g.maxWritesPerDay) + ' 条', '真实写回仅走 /api/write/guarded') +
    '</div>' +
    '<div class="legacy-split">' +
    panel('🛡️ 护栏使用情况',
      autoBar('单日写回配额', guardUsage.quotaUsed || 0, guardUsage.maxWritesPerDay || g.maxWritesPerDay || 0, ' 条') +
      autoBar('本轮预算影响', guardUsage.roundImpactUsed || 0, guardUsage.maxRoundImpact || g.maxRoundImpact || 0, ' 元') +
      '<div class="auto-bar-row"><div class="auto-bar-label"><span>冷却中对象</span><b>' +
      num(guardUsage.cooldownActive || 0) + ' 个 · 冷却窗口 ' + num(g.cooldownMin) + ' 分钟</b></div>' +
      '<div class="auto-bar"><div class="auto-bar-fill" style="width:0%"></div></div></div>' +
      '<p class="legacy-muted" style="margin:10px 0 0">' + esc(guard.note || '') + '</p>') +
    panel('📐 调整幅度分布',
      ampRows || '<div class="empty-hint">本轮没有带数值幅度的建议。</div>') +
    '</div>' +
    panel('🚫 拦截与门槛过滤',
      (guardBlocked || '<div style="font-size:12px;color:var(--text-secondary)">本轮没有被护栏拦截的条目。</div>') +
      '<div style="margin-top:10px;font-size:12px;color:var(--text-secondary);line-height:1.9">' +
      '门槛过滤：消耗不足 ' + num(skipped.minGate) + ' 条 · 维持观察 ' + num(skipped.hold) + ' 条 · 缺对象 ID ' + num(skipped.missingId) + ' 条' +
      '<br>配置：消耗门槛 ' + money(g.minSpend) + ' · 点击门槛 ' + num(g.minClick) + ' · 出价区间 ' + money(g.bidFloor) + ' ~ ' + money(g.bidCeil) + '</div>') +
    '</div>';

  // ---------- 规则健康度 ----------
  const ruleRows = (rules.rows || []).map(r => {
    const w = Number(r.weight);
    const color = w === 0 ? 'var(--jd-red)' : (w < 1 ? '#b45309' : 'var(--success)');
    return '<tr><td style="font-weight:600">' + esc(r.rule) + '</td><td>' + esc(r.channel) + '</td>' +
      '<td style="font-size:12px;color:var(--text-secondary)">' + esc(r.threshold || '—') + '</td>' +
      '<td class="numeric">' + num((ov.rules && ov.rules.byRule && ov.rules.byRule[r.rule]) || 0) + '</td>' +
      '<td class="numeric">' + num(r.samples) + '</td>' +
      '<td class="numeric">' + (r.winRate == null ? '—' : pct(r.winRate)) + '</td>' +
      '<td class="numeric" style="color:' + color + ';font-weight:600">' + w.toFixed(1) + '</td>' +
      '<td style="color:' + color + '">' + esc(r.status) + '</td></tr>';
  }).join('');
  const ruleHtml = '<div id="sec-rule" class="auto-section">' +
    panel('🩺 规则健康度',
      (rules.hasHistory ? '' : '<div class="auto-note">暂无历史归因（本批不写回，不会产生归因记录），胜率与样本为空，权重为初始值 1.0。</div>') +
      (ruleRows ? '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr><th>规则</th><th>渠道</th><th>阈值</th><th class="numeric">本轮命中</th><th class="numeric">样本</th><th class="numeric">胜率</th><th class="numeric">权重</th><th>状态</th></tr></thead><tbody>' + ruleRows + '</tbody></table></div>'
        : '<div class="empty-hint legacy-empty"><h3>暂无规则</h3><p>执行一次清单生成后会写入规则目录。</p></div>')) +
    '</div>' +
    '<div class="auto-section">' + panel('🧠 LLM 诊断', autoLlmHtml(llm)) + '</div>';

  // ---------- 预算节奏 ----------
  const pacingRows = (budget.rows || []).slice(0, 60).map(r => {
    const color = r.stage === '放量' ? 'var(--success)' : (r.stage === '衰退' ? 'var(--jd-red)' : (r.stage === '冷启动' ? '#b45309' : 'var(--text-secondary)'));
    return '<tr><td>' + esc(r.planName) + '<div style="color:var(--text-secondary);font-size:11px">' + esc(r.businessLabel) + '</div></td>' +
      '<td style="color:' + color + ';font-weight:600">' + esc(r.stage) + '</td>' +
      '<td class="numeric">' + money(r.budget) + '</td>' +
      '<td class="numeric">' + money(r.suggested) + '</td>' +
      '<td class="numeric">' + (r.delta ? (r.delta > 0 ? '<span style="color:var(--jd-red)">+' : '<span style="color:var(--success)">') + money(r.delta).replace('¥', '¥') + '</span>' : '维持') + '</td>' +
      '<td class="numeric">' + roiText(r.roi) + '</td>' +
      '<td style="font-size:11px;color:var(--text-secondary)">' + esc(r.reason) + '</td></tr>';
  }).join('');
  const budgetHtml = '<div id="sec-budget" class="auto-section">' +
    '<div class="stat-row cols-4">' +
    statCard('在算计划', num(budget.summary && budget.summary.plans), '按区间计划级事实') +
    statCard('放量 / 衰退', num(budget.summary && budget.summary.up) + ' / ' + num(budget.summary && budget.summary.down), '稳定 ' + num(budget.summary && budget.summary.stable) + ' · 冷启动 ' + num(budget.summary && budget.summary.cold)) +
    statCard('增预算合计', money(budget.summary && budget.summary.addTotal), '放量计划') +
    statCard('净调整', money(budget.summary && budget.summary.netTotal), '增 − 减') +
    '</div>' +
    panel('⏱️ 日预算分配建议',
      (pacingRows ? '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr><th>计划</th><th>阶段</th><th class="numeric">当前日均</th><th class="numeric">建议日预算</th><th class="numeric">变化</th><th class="numeric">ROI</th><th>依据</th></tr></thead><tbody>' + pacingRows + '</tbody></table></div>'
        : '<div class="empty-hint legacy-empty"><h3>暂无预算节奏数据</h3><p>当前区间没有计划级事实，先执行 collect:legacy。</p></div>') +
      '<p class="legacy-muted" style="margin:10px 0 0">' + esc(budget.note || '') + '</p>') +
    '</div>';

  // ---------- 效果复盘 ----------
  const at = attr.summary || {};
  const attrHtml = '<div id="sec-attrib" class="auto-section">' +
    '<div class="stat-row cols-5">' +
    statCard('归因总数', num(at.total), 'T+1 / T+3 / T+7') +
    statCard('有效', num(at.effective), '调后 ROI 提升') +
    statCard('无效', num(at.ineffective), '变化不显著') +
    statCard('有害', num(at.harmful), 'ROI 明显下滑') +
    statCard('待回填', num(at.pending), '未到观察日') +
    '</div>' +
    panel('📈 调后归因明细',
      '<div class="legacy-table-wrap"><table class="jd-table"><thead><tr>' +
      ['记录 ID', '动作类型', '计划 / 对象', '调整前', '调整后', '命中规则', 'T+1', 'T+3', 'T+7', '结论'].map(h => '<th>' + h + '</th>').join('') +
      '</tr></thead><tbody><tr><td colspan="10" style="text-align:center;padding:26px;color:var(--text-secondary)">' +
      '暂无归因记录。' + esc(attr.note || '') + '</td></tr></tbody></table></div>' +
      '<p class="legacy-muted" style="margin:10px 0 0">结构字段：' + (attr.structure || []).map(esc).join(' · ') + '</p>') +
    '</div>';

  $('content').innerHTML = head + overviewHtml + '<div class="auto-section">' + autoWritePanel(write) + '</div>' + listHtml + arbHtml + guardHtml + ruleHtml + budgetHtml + attrHtml;
}

function autoLlmHtml(llm) {
  return '<div style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap">' +
    '<div style="font-size:26px">🧠</div>' +
    '<div style="flex:1;min-width:260px">' +
    '<div style="font-weight:600;margin-bottom:4px">' + esc(llm.message || '未配置模型') + '</div>' +
    '<div class="legacy-muted" style="line-height:1.8">' + esc(llm.detail || '') + '</div>' +
    '</div><div><span class="legacy-chip gray">接口已预留</span></div></div>';
}

// ===================== 自动中心 · 批 4 本地动作 UI =====================

function autoGuardModal() {
  const g = window.__autoGuard || {};
  const f = (id, label, val, step, min, max) =>
    '<label style="display:flex;justify-content:space-between;gap:10px;margin:6px 0;">' + label +
    '<input id="' + id + '" class="search-input" type="number" step="' + step + '" min="' + min + '" max="' + max +
    '" value="' + esc(String(val == null ? '' : val)) + '" style="width:120px;"></label>';
  openModal('护栏设置（本地判定）',
    '<p class="legacy-muted">保存后只影响本看板规则引擎与预演判定；真实写回仍受 L1/L2/L3/L4 四层限制。</p>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0 18px;">' +
    f('gAdj', '单次幅度上限 (%)', g.maxAdjustPct, '1', 1, 100) +
    f('gDaily', '单日累计上限 (%)', g.maxDailyPct, '1', 1, 100) +
    f('gCool', '冷却（分钟）', g.cooldownMin, '1', 0, 1440) +
    f('gQuota', '单日写回配额（条）', g.maxWritesPerDay, '1', 1, 5000) +
    f('gSpend', '消耗门槛（元）', g.minSpend, '1', 0, 1000000) +
    f('gClick', '点击门槛', g.minClick, '1', 0, 1000000) +
    f('gFloor', '出价下限（元）', g.bidFloor, '0.01', 0.01, 100) +
    f('gCeil', '出价上限（元）', g.bidCeil, '0.01', 0.01, 100) +
    f('gImpact', '单轮预算影响（元）', g.maxRoundImpact, '100', 0, 10000000) +
    '</div><div style="margin-top:12px;"><button class="btn btn-primary" onclick="autoGuardSave()">保存护栏</button></div>');
}

async function autoGuardSave() {
  const numOf = id => Number((($(id) || {}).value || '').trim());
  const body = {
    maxAdjustPct: numOf('gAdj'), maxDailyPct: numOf('gDaily'), cooldownMin: numOf('gCool'),
    maxWritesPerDay: numOf('gQuota'), minSpend: numOf('gSpend'), minClick: numOf('gClick'),
    bidFloor: numOf('gFloor'), bidCeil: numOf('gCeil'), maxRoundImpact: numOf('gImpact')
  };
  const res = await autoPost('/api/legacy/automation/guardrails', body);
  if (!res.ok) { openModal('保存失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  openModal('护栏已保存', '<p>' + (res.data.applied || []).map(x => esc(x.label + ' → ' + x.value)).join('<br>') + '</p>' +
    '<p class="legacy-muted">' + esc(res.data.note || '') + '</p>' +
    '<button class="btn btn-primary" onclick="renderPage()">刷新页面</button>');
}

function autoUploadModal() {
  openModal('上传向导（CSV → 本地导入）',
    '<p class="legacy-muted">必需列：planId / campaignId；可选：planName、budget、status、stage。文件不会上传京东。</p>' +
    '<input type="file" id="autoCsvFile" accept=".csv,text/csv" onchange="autoReadCsv(this)">' +
    '<textarea id="autoCsvText" class="search-input" style="width:100%;height:180px;margin-top:10px;font-family:monospace;" ' +
    'placeholder="planId,planName,budget,status,stage&#10;10001,计划A,300,投放中,稳定"></textarea>' +
    '<div style="margin-top:10px;display:flex;gap:8px;align-items:center;">' +
    '<button class="btn btn-primary" onclick="autoUploadCsv()">导入 CSV</button>' +
    '<span class="legacy-muted">上限 2 MB；导入后可在「创建策略」里选择该批次。</span></div>');
}

function autoReadCsv(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function () {
    const el = $('autoCsvText');
    if (el) el.value = String(reader.result || '');
  };
  reader.readAsText(file);
}

async function autoUploadCsv() {
  const content = (($('autoCsvText') || {}).value || '');
  if (!content.trim()) { openModal('导入失败', 'CSV 内容为空。'); return; }
  const file = (($('autoCsvFile') || {}).files || [])[0];
  const res = await autoPost('/api/legacy/automation/import', {
    filename: file ? file.name : '粘贴导入', content: content
  });
  if (!res.ok) { openModal('导入失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  const d = res.data;
  window.__autoLastImport = d.importId;
  openModal('导入成功 · ' + num(d.rowsCount) + ' 行',
    '<p>批次 <code>' + esc(d.importId) + '</code> · 识别列：' + esc((d.columns || []).join('、')) +
    (d.ignored && d.ignored.length ? ' · 忽略：' + esc(d.ignored.join('、')) : '') + '</p>' +
    table([
      { key: 'planId', label: '计划 ID' }, { key: 'planName', label: '计划名' },
      { key: 'budget', label: '预算', num: true, render: r => r.budget == null ? '—' : money(r.budget) },
      { key: 'status', label: '状态' }, { key: 'stage', label: '阶段' }
    ], d.preview || [], { emptyTitle: '没有预览行' }) +
    '<p class="legacy-muted">' + esc(d.note || '') + '</p>');
}

async function autoScanDirectory() {
  const res = await autoPost('/api/legacy/automation/scan-dir', {});
  if (!res.ok) { openModal('目录扫描失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  const d = res.data;
  openModal('目录扫描 · ' + esc(d.dir),
    (d.files && d.files.length
      ? table([
        { key: 'name', label: '文件' },
        { key: 'rows', label: '行数', num: true, render: r => num(r.rows) },
        { key: 'size', label: '大小', num: true, render: r => num(r.size) + ' B' },
        { key: 'mtime', label: '修改时间' },
        { key: 'error', label: '解析' , render: r => r.error ? '<span style="color:var(--jd-red)">' + esc(r.error) + '</span>' : '正常' },
        { key: 'ops', label: '操作', render: r => '<button class="btn btn-default btn-xs" onclick="autoImportDir(\'' + esc(r.name) + '\')">导入</button>' }
      ], d.files, {}) +
        '<p class="legacy-muted">' + esc(d.note || '') + '</p>'
      : emptyBox('目录为空', esc(d.note || '') + '<br><br>路径：<code>' + esc(d.dir) + '</code>')));
}

async function autoImportDir(name) {
  const res = await autoPost('/api/legacy/automation/import-dir', { name: name });
  if (!res.ok) { openModal('导入失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  window.__autoLastImport = res.data.importId;
  openModal('已导入 ' + esc(name), '批次 <code>' + esc(res.data.importId) + '</code> · ' + num(res.data.rowsCount) + ' 行。' +
    '<br><span class="legacy-muted">下一步：创建策略并立即扫描。</span>');
}

async function autoStrategyModal() {
  let imports = [];
  try { const r = await api('/api/legacy/automation/imports'); imports = r.rows || []; } catch (e) { imports = []; }
  const kinds = [['keyword', '关键词出价'], ['budget', '计划预算'], ['crowd', '人群溢价'], ['planPause', '暂停计划']];
  openModal('创建策略（本地草稿）',
    '<div class="legacy-toolbar"><label>策略名 <input id="stName" class="search-input" style="width:220px" placeholder="例如 周度关键词调价"></label>' +
    '<label>导入批次 <select id="stImport" class="search-input"><option value="">不使用导入</option>' +
    imports.map(i => '<option value="' + esc(i.id) + '"' + (window.__autoLastImport === i.id ? ' selected' : '') + '>' +
      esc(i.filename || i.id) + ' · ' + num(i.rowsCount) + ' 行</option>').join('') + '</select></label></div>' +
    '<div style="margin:10px 0;"><b>允许扫描的建议类型</b><br>' +
    kinds.map(k => '<label style="margin-right:14px;"><input type="checkbox" class="stKind" value="' + k[0] + '"' +
      (k[0] === 'keyword' || k[0] === 'budget' ? ' checked' : '') + '> ' + k[1] + '</label>').join('') + '</div>' +
    '<p class="legacy-muted">创意删除 / 全店推广 / 推荐单元 / 流量包没有写回能力，不进入策略。</p>' +
    '<button class="btn btn-primary" onclick="autoStrategySave()">保存策略</button>');
}

async function autoStrategySave() {
  const name = (($('stName') || {}).value || '').trim();
  const importId = (($('stImport') || {}).value || '');
  const kinds = Array.prototype.slice.call(document.querySelectorAll('.stKind:checked')).map(x => x.value);
  if (!name) { openModal('创建失败', '策略名称必填。'); return; }
  const res = await autoPost('/api/legacy/automation/strategy', { name: name, importId: importId || null, kinds: kinds });
  if (!res.ok) { openModal('创建失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  const st = res.data.strategy || {};
  openModal('策略已创建', '<p><b>' + esc(st.name) + '</b> · ' + esc((st.kinds || []).join(' / ')) + ' · 导入 ' + num(st.plansCount) + ' 行</p>' +
    '<p class="legacy-muted">' + esc(res.data.note || '') + '</p>');
}

async function autoScanNow() {
  openModal('立即扫描', '<div class="legacy-loading">基于本地事实表重算清单…</div>');
  const res = await autoPost('/api/legacy/automation/scan', { start: state.dc.start, end: state.dc.end });
  if (!res.ok) { openModal('扫描失败', esc((res.data && res.data.message) || ('HTTP ' + res.status))); return; }
  const c = res.data.counts || {};
  openModal('扫描完成 · ' + esc(res.data.runId),
    '<div class="stat-row cols-4">' +
    statCard('清单总数', num(c.total), '含合并 ' + num(c.merged)) +
    statCard('待处理', num(c.pending), '') +
    statCard('护栏拦截', num(c.blocked), '') +
    statCard('冲突', num(c.conflicts), '') +
    '</div><p class="legacy-muted">' + esc(res.data.note || '') + '</p>' +
    '<button class="btn btn-primary" onclick="closeModal();renderPage()">查看新清单</button>');
}

async function autoAudit() {
  let d;
  try { d = await api('/api/legacy/automation/audit?limit=100'); }
  catch (e) { openModal('审计日志加载失败', esc(e.message)); return; }
  const stats = d.stats || {};
  const rows = (d.rows || []).map(r => Object.assign({}, r, {
    statusText: r.decision + (r.statusCode ? ' · ' + r.statusCode : ''),
    dryRunText: r.dryRun ? '预演' : '真实'
  }));
  openDrawer('审计日志（write_audit）',
    '<div class="stat-row cols-4">' +
    statCard('总记录', num(stats.total || 0), '全部审计') +
    statCard('预演', num(stats.preview || 0), 'dryRun') +
    statCard('拒绝', num(stats.rejected || 0), '护栏/白名单') +
    statCard('已写入', num(stats.written || 0), '真实写回') +
    '</div>' +
    table([
      { key: 'createdAt', label: '时间' },
      { key: 'capability', label: '能力' },
      { key: 'method', label: '方法', render: r => '<span style="font-size:11px;word-break:break-all;">' + esc(r.method || '—') + '</span>' },
      { key: 'dryRunText', label: '类型' },
      { key: 'statusText', label: '结论', render: r => '<span style="color:' + (r.decision === 'written' ? '#15803d' : (r.decision === 'preview' ? '#b45309' : 'var(--jd-red)')) + ';">' + esc(r.statusText) + '</span>' },
      { key: 'layer', label: '层级' },
      { key: 'reason', label: '原因', render: r => '<span style="font-size:11px;">' + esc(r.reason || '—') + '</span>' },
      { key: 'diff', label: 'diff', render: r => '<span style="font-size:11px;">' + esc(r.diff || '—') + '</span>' }
    ], rows, { emptyTitle: '暂无审计记录', emptyDesc: '在建议上点预演或确认写入后，这里会出现能力、方法、层级与 diff。' }) +
    '<p class="legacy-muted">' + esc(d.note || '') + '</p>');
}

// ===================== 洞察报表 =====================

async function renderInsight(seq) {
  const url = '/api/legacy/insight?start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end) +
    '&roi=' + encodeURIComponent(state.insight.roi) + '&cost=' + encodeURIComponent(state.insight.cost);
  let d;
  try { d = await api(url); }
  catch (e) {
    if (seq === state.seq) $('content').innerHTML = pageHead('洞察报表', '人群洞察 + 货品四象限', '<span class="legacy-chip">本地聚合</span>') + dcTabs('dc-insight') + errorBox('洞察报表加载失败', e);
    return;
  }
  if (seq !== state.seq) return;
  const c = d.crowd || {};
  const p = d.product || {};
  let html = pageHead('洞察报表', '人群洞察 + 货品四象限 · ' + d.start + ' ~ ' + d.end + '（' + d.days + ' 天）', '<span class="legacy-chip">本地聚合</span>');
  html += dcTabs('dc-insight');
  html += '<div class="legacy-toolbar">' +
    '<label>象限消耗阈值 <input class="search-input" style="width:120px;" value="' + esc(state.insight.cost) + '" placeholder="默认中位数" onchange="insightSet(\'cost\',this.value)"></label>' +
    '<label>象限 ROI 阈值 <input class="search-input" style="width:90px;" value="' + esc(state.insight.roi) + '" onchange="insightSet(\'roi\',this.value)"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="renderPage()">重算象限</button>' +
    '<span class="legacy-muted">当前阈值：消耗 ≥ ' + money(d.threshold.cost) + ' · ROI ≥ ' + d.threshold.roi + '</span></div>';

  html += '<div class="panel" style="border-left:4px solid var(--jd-red);margin-bottom:12px;"><div class="panel-body">' +
    '<div style="font-weight:600;margin-bottom:6px;">结论摘要</div>' +
    '<div class="legacy-muted" style="line-height:1.9;">① ' + esc(d.summary.crowd) + '<br>② ' + esc(d.summary.product) + '<br>③ ' + esc(d.summary.gap) + '</div></div></div>';

  html += '<div class="stat-row cols-4">' +
    statCard('人群数', num(c.totals && c.totals.crowds), '覆盖量接口不可用') +
    statCard('人群消耗', money(c.totals && c.totals.cost), 'dmpDetail.v1') +
    statCard('人群 ROI', roiText(c.totals && c.totals.roi), '') +
    statCard('高潜人群', num((c.highPotential || []).length), '低消耗高 ROI') +
    '</div>';

  html += '<div class="legacy-split">' +
    panel('👥 TOP 人群画像', table([
      { key: 'name', label: '人群' },
      { key: 'typeLabel', label: '类型' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
      { key: 'cover', label: '覆盖量', num: true, render: () => '—' }
    ], c.top || [], { emptyTitle: '没有人群数据', emptyDesc: '先采集 dmpDetail.v1。' })) +
    panel('🧩 消耗结构（按人群类型）', table([
      { key: 'label', label: '类型' },
      { key: 'crowds', label: '人群数', num: true, render: r => num(r.crowds) },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'share', label: '占比', num: true, render: r => pct(r.share) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) }
    ], c.byType || [], { emptyTitle: '没有类型结构' })) +
    '</div>';

  html += '<div style="margin-top:16px;">' + panel('📌 消耗结构（按计划 TOP10）', table([
    { key: 'name', label: '计划' },
    { key: 'crowds', label: '人群数', num: true, render: r => num(r.crowds) },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
  ], c.byPlan || [], { emptyTitle: '该区间没有人群投放' })) + '</div>';

  html += '<div style="margin-top:16px;">' + panel('🚀 高潜人群（低消耗高 ROI）', table([
    { key: 'name', label: '人群' },
    { key: 'typeLabel', label: '类型' },
    { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
    { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
    { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
  ], c.highPotential || [], { emptyTitle: '暂无高潜人群', emptyDesc: '筛选条件：消耗低于中位数、ROI ≥ 2、点击 ≥ 20。' })) + '</div>';

  html += '<h3 style="margin:20px 0 10px;">货品四象限（' + num(p.skuCount) + ' 个有消耗 SKU）</h3>';
  html += '<div class="stat-row cols-4">' + (p.quadrants || []).map(q => {
    const color = q.tone === 'bad' ? 'var(--jd-red)' : (q.tone === 'good' ? 'var(--success)' : '');
    return '<div class="stat-card" style="cursor:pointer;border-top:3px solid ' + (color || 'var(--border)') + ';" onclick="insightJump(\'' + q.key + '\')">' +
      '<div class="s-label">' + esc(q.label) + '</div>' +
      '<div class="s-value" style="' + (color ? 'color:' + color + ';' : '') + '">' + num(q.skuCount) + ' <span style="font-size:12px;color:var(--text-secondary)">个 SKU</span></div>' +
      '<div class="s-change">消耗 ' + money(q.cost) + ' · 占比 ' + pct(q.costShare) + '<br>平均 ROI ' + roiText(q.roiAvg) + ' · ' + esc(q.action) + '</div></div>';
  }).join('') + '</div>';
  for (const q of p.quadrants || []) {
    html += '<div id="quad-' + q.key + '" style="margin-top:12px;">' + panel('📦 ' + q.label + ' · TOP5',
      table([
        { key: 'skuName', label: 'SKU' },
        { key: 'category', label: '品类' },
        { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
        { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) },
        { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) }
      ], q.top || [], { emptyTitle: '该象限没有 SKU' })) + '</div>';
  }
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.coverageApi.reason) + '<br>' + esc(d.note) + '</p>';
  $('content').innerHTML = html;
}

function insightSet(k, v) { state.insight[k] = v; }
function insightJump(k) {
  const el = $('quad-' + k);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ===================== 站外广告 =====================

// ===================== 站外广告（工具批 3） =====================

function zwSetMedia(k) {
  state.zw.media = k;
  renderPage();
}
function zwSort(f) {
  if (state.zw.sort === f) state.zw.order = state.zw.order === 'desc' ? 'asc' : 'desc';
  else { state.zw.sort = f; state.zw.order = 'desc'; }
  renderPage();
}

async function renderZhanwai(seq) {
  let d;
  try {
    d = await api('/api/legacy/zhanwai?start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end) +
      '&media=' + state.zw.media + '&sort=' + state.zw.sort + '&order=' + state.zw.order);
  } catch (e) {
    if (seq === state.seq) $('content').innerHTML = pageHead('站外广告', '媒体结构 + 权限说明', '') + errorBox('站外广告加载失败', e);
    return;
  }
  if (seq !== state.seq) return;
  window.__zw = d;
  const ch = d.channel;
  let html = pageHead('站外广告', '腾讯 / 字节 双媒体 · ' + d.start + ' ~ ' + d.end + '（' + d.days + ' 天）',
    '<span class="legacy-chip gray">结构接口未授权</span>');
  html += '<div class="stat-row cols-4">' +
    statCard('站外消耗', ch ? money(ch.cost) : '—', 'zwgg.account.query 汇总') +
    statCard('站外 GMV', ch ? money(ch.gmv) : '—', '汇总口径') +
    statCard('站外 ROI', ch ? roiText(ch.roi) : '—', ch ? '订单 ' + num(ch.orders) : '') +
    statCard('CPC', ch ? cpcText(ch.cpc) : '—', ch ? '点击 ' + num(ch.clicks) : '') +
    '</div>';
  html += '<div class="legacy-toolbar">' +
    '<label>开始 <input type="date" class="search-input" value="' + esc(state.dc.start) + '" onchange="kcStart(this.value)"></label>' +
    '<label>结束 <input type="date" class="search-input" value="' + esc(state.dc.end) + '" onchange="kcEnd(this.value)"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="renderPage()">查询</button>' +
    (d.mediaTabs || []).map(t => '<span class="legacy-chip' + (state.zw.media === t.key ? '' : ' gray') +
      '" style="cursor:pointer;" onclick="zwSetMedia(\'' + esc(t.key) + '\')">' + esc(t.label) + ' · ' + num(t.methods) + ' 个只读接口</span>').join('') +
    '</div>';
  html += sortChips([['cost', '消耗'], ['roi', 'ROI'], ['clicks', '点击']], d.sort, 'zwSort');
  html += '<p class="legacy-muted">媒体拆分：' + esc(d.mediaSplit.reason) + '</p>';
  html += '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;">' +
    (d.sections || []).map(s =>
      '<div class="stat-card" style="cursor:pointer;border-left:4px solid var(--jd-red);" onclick="zwOpenSection(\'' + esc(s.key) + '\')">' +
      '<div class="s-label">' + esc(s.label) + '</div>' +
      '<div class="s-value" style="font-size:20px;">' + num((s.methods || []).length) + ' 个接口</div>' +
      '<div class="s-change" style="white-space:normal;">' + ((s.methods || []).length ? 'blocked：未授权，点击查看接口名与申请步骤' : '旧版无该层只读接口（写方法不列出），点击查看说明') + '</div></div>').join('') +
    '</div>';
  html += '<div style="margin-top:16px;">' + panel('🔐 缺失权限与申请路径',
    '<p><strong>缺失 scope：</strong>' + esc(d.permission.scope) + '</p>' +
    '<p><strong>当前状态：</strong>' + esc(d.permission.status) + '</p>' +
    '<ol style="margin:8px 0 8px 20px;line-height:1.9;">' + d.permission.applySteps.map(x => '<li>' + esc(x) + '</li>').join('') + '</ol>' +
    '<p class="legacy-muted">' + esc(d.permission.errorHint) + '</p>' +
    '<p class="legacy-muted">' + esc(d.emptyReason) + '</p>') + '</div>';
  html += '<div style="margin-top:16px;">' + panel('🔎 接口探测结论',
    d.probes.length ? table([
      { key: 'method', label: '接口' },
      { key: 'scope', label: '用途' },
      { key: 'status', label: '结论' },
      { key: 'code', label: '错误码', render: r => esc(r.code || '—') },
      { key: 'message', label: '错误信息' },
      { key: 'probedAt', label: '探测时间' }
    ], d.probes, {}) : emptyBox('尚未执行探测',
      '站外结构接口 rtbad.faced.zw.* 需要凭证执行 npm run probe:zhanwai 后才能记录错误码；当前环境没有凭证，因此这里不写结论。' +
      '<br><br>已确认可用的只有汇总：zwgg.account.query（账户报表）与 zwgg.effect.query（效果报表）。')) + '</div>';
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.note) + '</p>';
  $('content').innerHTML = html;
}

function zwOpenSection(key) {
  const d = window.__zw || {};
  const s = (d.sections || []).find(x => x.key === key);
  if (!s) return;
  openModal('站外 · ' + s.label + '（blocked）',
    '<div class="panel" style="border-left:4px solid var(--jd-red);margin-bottom:12px;"><div class="panel-body" style="color:var(--jd-red);font-size:13px;">' +
    esc(s.reason) + '</div></div>' +
    table([
      { key: 'desc', label: '用途' },
      { key: 'method', label: '接口方法' }
    ], s.methods || [], { emptyTitle: '该媒体没有登记这一层的只读接口' }) +
    '<p class="legacy-muted" style="margin-top:10px;">申请步骤：<br>' +
    (d.permission.applySteps || []).map((x, i) => (i + 1) + '. ' + esc(x)).join('<br>') + '</p>');
}

// ===================== 行业大盘（工具批 3） =====================

function indSetSection(k) {
  state.ind.section = k;
  renderPage();
}

async function renderIndustry(seq) {
  let d;
  try {
    d = await api('/api/legacy/industry?start=' + encodeURIComponent(state.dc.start) + '&end=' + encodeURIComponent(state.dc.end) +
      '&section=' + state.ind.section);
  } catch (e) {
    if (seq === state.seq) $('content').innerHTML = pageHead('行业大盘', '行业榜单与竞争分析', '') + errorBox('行业大盘加载失败', e);
    return;
  }
  if (seq !== state.seq) return;
  window.__ind = d;
  const cur = (d.sections || []).find(s => s.key === d.section) || d.sections[0] || { methods: [], reason: '' };
  let html = pageHead('行业大盘', '整体 / 品牌 / 关键词 / 搜索词 / 竞争 / 类目 · ' + d.start + ' ~ ' + d.end,
    '<span class="legacy-chip gray">行业数据包未开通</span>');
  html += '<div class="legacy-toolbar">' +
    '<label>开始 <input type="date" class="search-input" value="' + esc(state.dc.start) + '" onchange="kcStart(this.value)"></label>' +
    '<label>结束 <input type="date" class="search-input" value="' + esc(state.dc.end) + '" onchange="kcEnd(this.value)"></label>' +
    '<button class="btn btn-primary btn-sm" onclick="renderPage()">查询</button>' +
    (d.sections || []).map(s => '<span class="legacy-chip' + (d.section === s.key ? '' : ' gray') +
      '" style="cursor:pointer;" onclick="indSetSection(\'' + esc(s.key) + '\')">' + esc(s.label) + ' · ' + num(s.methods.length) + '</span>').join('') +
    '</div>';
  html += '<div class="panel" style="border-left:4px solid var(--jd-red);margin-bottom:12px;"><div class="panel-body">' +
    '<h3 style="margin:0 0 8px;">' + esc(cur.label) + ' · blocked</h3>' +
    '<p style="color:var(--jd-red);font-size:13px;">' + esc(cur.reason || '') + '</p>' +
    '<p><strong>必填参数：</strong>' + (cur.required || []).map(esc).join(' · ') + '</p>' +
    table([
      { key: 'desc', label: '榜单 / 分析用途' },
      { key: 'method', label: '接口方法' }
    ], cur.methods || [], { emptyTitle: '该分区没有登记只读接口' }) +
    '</div></div>';
  html += '<div style="margin-top:16px;">' + panel('🧭 权限申请（行业数据包）',
    '<p><strong>scope：</strong>' + esc(d.permission.scope) + '</p>' +
    '<p><strong>状态：</strong>' + esc(d.permission.status) + '</p>' +
    '<ol style="margin:8px 0 8px 20px;line-height:1.9;">' + d.permission.applySteps.map(x => '<li>' + esc(x) + '</li>').join('') + '</ol>' +
    '<p class="legacy-muted">' + esc(d.permission.errorHint) + '</p>') + '</div>';
  html += '<div style="margin-top:16px;">' + panel('🏷️ 类目加载', emptyBox('类目树未授权',
    esc(d.categories.reason) + '<br><br>下方「自有账户品类消耗 Top」来自 account.query 品类维度，是真实数据，可先用于品类复盘。')) + '</div>';
  html += '<div style="margin-top:16px;">' + panel('📊 自有账户品类消耗 Top（替代参考，非行业榜单）',
    table([
      { key: 'name', label: '品类' },
      { key: 'cost', label: '消耗', num: true, render: r => money(r.cost) },
      { key: 'clicks', label: '点击', num: true, render: r => num(r.clicks) },
      { key: 'orders', label: '订单', num: true, render: r => num(r.orders) },
      { key: 'gmv', label: 'GMV', num: true, render: r => money(r.gmv) },
      { key: 'roi', label: 'ROI', num: true, render: r => roiText(r.roi) }
    ], d.selfCategories || [], {
      emptyTitle: '自有品类数据为空或全部未映射',
      emptyDesc: '先补 dim.sku_category_map 或导入货号映射，品类才可聚合。'
    }) + '<p class="legacy-muted" style="margin-top:8px;">' + esc(d.selfCategoryNote) + '</p>') + '</div>';
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.note) + '</p>';
  $('content').innerHTML = html;
}

// ===================== 营销 API（工具批 3） =====================

async function renderApi(seq) {
  let d;
  let meta;
  try {
    const [a, b] = await Promise.all([
      api('/api/legacy/api-registry?q=' + encodeURIComponent(state.apiq.q) +
        '&module=' + encodeURIComponent(state.apiq.module) + '&page=' + state.apiq.page + '&pageSize=20'),
      api('/api/meta')
    ]);
    d = a; meta = b;
  } catch (e) {
    if (seq === state.seq) $('content').innerHTML = pageHead('营销API', '旧版接口注册表（只读）', '') + errorBox('接口清单加载失败', e);
    return;
  }
  if (seq !== state.seq) return;
  const st = d.stats || {};
  let html = pageHead('营销API', '旧版注册表只读接口 · 可搜索 / 按模块筛选',
    '<span class="legacy-chip">写方法不列出</span>' +
    '<span class="legacy-chip gray">数据源：' + esc(meta.dataSource || 'unknown') + '</span>' +
    '<span class="legacy-chip gray">写回：' + (meta.writeEnabled ? '已开启' : '关闭') + '</span>' +
    '<span class="legacy-chip gray">凭证：' + (meta.dataSource === 'http' ? '已注入（不展示 appKey）' : '未注入') + '</span>');
  html += '<div class="stat-row cols-4">' +
    statCard('去重方法', num(d.scope.universe), '注册表 298 条 + 3 个运行时代理') +
    statCard('只读接口', num(d.scope.readRows), '本面板可检索') +
    statCard('写方法已隐藏', num(d.scope.writeHidden), '一律不列出') +
    statCard('模块', num(st.modules), '按旧版 27 模块归并') +
    '</div>';
  html += '<div class="legacy-toolbar">' +
    '<input class="search-input" id="apiQ" placeholder="搜索方法名 / 说明 / 模块" value="' + esc(state.apiq.q) + '" style="min-width:280px;">' +
    '<select id="apiModule" class="search-input">' +
    '<option value="all">全部模块</option>' +
    (d.modules || []).map(m => '<option value="' + esc(m.name) + '"' + (state.apiq.module === m.name ? ' selected' : '') + '>' +
      esc(m.name) + '（' + num(m.count) + '）</option>').join('') +
    '</select>' +
    '<button class="btn btn-primary btn-sm" onclick="apiSearch()">搜索</button>' +
    '<span class="legacy-muted">命中 ' + num(d.total) + ' 条 · 第 ' + d.page + ' / ' + d.totalPages + ' 页</span></div>';
  html += panel('🔌 只读接口清单', table([
    { key: 'module', label: '模块' },
    { key: 'method', label: '方法名' },
    { key: 'desc', label: '说明' },
    { key: 'kind', label: '类型', render: () => '<span class="legacy-chip">只读</span>' },
    {
      key: 'last', label: '最近调用',
      render: r => r.lastCall
        ? '<span style="color:' + (r.lastCall.status === 'ok' ? '#15803d' : 'var(--jd-red)') + ';">' +
          esc(r.lastCall.status) + (r.lastCall.httpStatus ? ' · ' + r.lastCall.httpStatus : '') + '</span>'
        : '<span class="legacy-muted">未调用</span>'
    },
    {
      key: 'ops', label: '操作',
      render: r => '<button class="btn btn-default btn-xs" onclick="event.stopPropagation();apiOpenDetail(\'' +
        esc(r.method) + '\')">模板 / 最近调用</button>'
    }
  ], d.rows, {
    emptyTitle: '没有匹配的只读接口',
    emptyDesc: '换个关键词或模块；写方法不会被列出。',
    rowAttr: r => 'class="dc-acc-row" onclick="apiOpenDetail(\'' + esc(r.method) + '\')"'
  }));
  html += '<div class="legacy-toolbar" style="justify-content:flex-end;">' +
    '<button class="btn btn-default btn-sm" onclick="apiPage(' + (d.page - 1) + ')"' + (d.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
    '<button class="btn btn-default btn-sm" onclick="apiPage(' + (d.page + 1) + ')"' + (d.page >= d.totalPages ? ' disabled' : '') + '>下一页</button></div>';
  html += '<p class="legacy-muted" style="margin-top:12px;">' + esc(d.note) + ' ' + esc(d.scope.note) + '</p>';
  $('content').innerHTML = html;
}

function apiSearch() {
  state.apiq.q = (($('apiQ') || {}).value || '').trim();
  state.apiq.module = (($('apiModule') || {}).value) || 'all';
  state.apiq.page = 1;
  renderPage();
}
function apiPage(n) {
  if (n < 1) return;
  state.apiq.page = n;
  renderPage();
}

async function apiOpenDetail(method) {
  openDrawer('接口详情', '<div class="legacy-loading">加载中…</div>');
  let d;
  try {
    d = await api(`/api/legacy/api-registry/detail?method=${encodeURIComponent(method)}`);
  } catch (e) {
    openDrawer('接口详情', emptyBox('加载失败', esc(e.message)));
    return;
  }
  window.__apiDetail = d;
  const e = d.entry;
  let body = '<div class="stat-row cols-2">' +
    statCard('模块', esc(e.module), e.source === 'runtime-proxy' ? '运行时代理补充' : '旧版注册表') +
    statCard('类型', '只读', d.proxyAllowed ? '在只读代理白名单内' : '未加入代理白名单') +
    '</div>';
  body += '<p style="word-break:break-all;"><strong>' + esc(e.method) + '</strong><br><span class="legacy-muted">' + esc(e.desc) + '</span></p>';
  body += panel('参数模板（按文档补全必填项）',
    '<pre id="apiTemplate" style="white-space:pre-wrap;font-size:12px;background:#fafafa;padding:10px;border-radius:6px;">' +
    esc(JSON.stringify(d.template, null, 2)) + '</pre>' +
    '<div class="legacy-toolbar"><button class="btn btn-default btn-sm" onclick="apiCopyTemplate()">复制模板</button>' +
    (d.proxyAllowed
      ? '<button class="btn btn-primary btn-sm" onclick="apiTryCall()">试调用（只读）</button>'
      : '<span class="legacy-chip gray">不在只读白名单，不能本页调用</span>') + '</div>' +
    '<p class="legacy-muted">' + esc(d.invokeHint) + '</p>');
  body += '<div style="margin-top:12px;">' + panel('最近一次调用',
    d.lastCall ? table([
      { key: 'calledAt', label: '时间' },
      { key: 'status', label: '状态', render: r => '<span style="color:' + (r.status === 'ok' ? '#15803d' : 'var(--jd-red)') + ';">' + esc(r.status) + '</span>' },
      { key: 'httpStatus', label: 'HTTP', num: true, render: r => num(r.httpStatus) },
      { key: 'message', label: '信息' },
      { key: 'rowsCount', label: '行数', num: true, render: r => num(r.rowsCount) },
      { key: 'durationMs', label: '耗时 ms', num: true, render: r => num(r.durationMs) }
    ], [d.lastCall], {}) +
      (d.lastCall.paramsSummary ? '<p class="legacy-muted">入参摘要：' + esc(d.lastCall.paramsSummary) + '</p>' : '') +
      (d.lastCall.responseSample ? '<pre style="white-space:pre-wrap;font-size:12px;background:#fafafa;padding:10px;border-radius:6px;">' +
        esc(d.lastCall.responseSample) + '</pre>' : '')
      : emptyBox('还没有调用记录', '可点「试调用（只读）」；结果会记录状态码、行数与首行脱敏样本，不保存凭证。')) + '</div>';
  body += '<div style="margin-top:12px;">' + panel('最近 5 次记录', table([
    { key: 'calledAt', label: '时间' },
    { key: 'status', label: '状态' },
    { key: 'httpStatus', label: 'HTTP', num: true, render: r => num(r.httpStatus) },
    { key: 'message', label: '信息' },
    { key: 'rowsCount', label: '行数', num: true, render: r => num(r.rowsCount) }
  ], d.calls || [], { emptyTitle: '暂无调用记录' })) + '</div>';
  body += '<p class="legacy-muted">' + esc(d.note) + '</p>';
  openDrawer('接口详情 · ' + e.module, body);
}

function apiCopyTemplate() {
  const d = window.__apiDetail;
  if (!d) return;
  const text = JSON.stringify(d.template, null, 2);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      openModal('已复制', '参数模板已复制到剪贴板。');
    }, function () {
      openModal('复制失败', '浏览器拒绝剪贴板权限，请手动选中模板复制。');
    });
  } else {
    openModal('复制模板', '<pre style="white-space:pre-wrap;font-size:12px;">' + esc(text) + '</pre>');
  }
}

async function apiTryCall() {
  const d = window.__apiDetail;
  if (!d) return;
  const tpl = JSON.parse(JSON.stringify(d.template));
  const text = JSON.stringify(tpl).replace(/\$\{start\}/g, state.dc.start).replace(/\$\{end\}/g, state.dc.end);
  let params;
  try { params = JSON.parse(text); } catch (e) { openModal('模板错误', esc(e.message)); return; }
  openModal('试调用（只读）', '<div class="legacy-loading">调用中…</div>');
  const res = await autoPost('/api/call', { method: d.entry.method, params: params });
  const x = res.data || {};
  let html = '<div class="panel" style="border-left:4px solid ' + (res.ok ? '#15803d' : 'var(--jd-red)') + ';">' +
    '<div class="panel-body" style="font-size:13px;">' +
    (res.ok ? '调用成功：返回 ' + num((x.rows || []).length) + ' 行。' : 'blocked：' + esc(x.message || ('HTTP ' + res.status))) +
    '</div></div>';
  if (res.ok && x.rows && x.rows.length) {
    html += '<pre style="white-space:pre-wrap;font-size:12px;background:#fafafa;padding:10px;border-radius:6px;max-height:320px;overflow:auto;">' +
      esc(JSON.stringify(x.rows.slice(0, 3), null, 2)) + '</pre>';
  }
  html += '<p class="legacy-muted">结果已写入本地调用日志；只保留状态码、行数与首行脱敏样本。</p>' +
    '<button class="btn btn-primary" style="margin-top:8px;" onclick="closeModal();apiOpenDetail(\'' + esc(d.entry.method) + '\')">查看最近一次调用</button>';
  openModal('试调用结果', html);
}

function renderPlaceholder(seq, id) {
  if (seq !== state.seq) return;
  const titles = { dmp: 'DMP人群管理', kwords: '关键词管理', sku: 'SKU创意管理', automation: '自动调整中心', 'ai-tuner': 'AI 调优', industry: '行业大盘', api: '营销API', zhanwai: '站外广告', 'dc-insight': '洞察报表' };
  const title = titles[id] || pageTitle(id);
  let reason = '该页依赖后续批次的只读接口或管理能力，当前保留路由壳与空态。';
  if (id === 'dc-insight') reason = '洞察报表依赖人群/货品洞察接口，当前真实库没有对应事实表；只提供入口，不展示模拟洞察。';
  if (id === 'ai-tuner') reason = 'AI 调优依赖模型配置；自动调整中心已预留 LLM 诊断接口与「未配置模型」空态。';
  if (id.indexOf('kc-') === 0) reason = '快车各场景页依赖后续批次的计划/关键词/人群事实表；当前只保留路由壳。';
  $('content').innerHTML = pageHead(title, '旧版页面迁移占位', '<span class="legacy-chip gray">后续批次</span>') +
    emptyBox('本页暂未迁移', esc(reason) + '<br><br><button class="btn btn-primary btn-sm" onclick="navigate(\'home\')">返回首页</button>' +
      ' <button class="btn btn-default btn-sm" onclick="navigate(\'dc-account\')">查看账户报表</button>');
}

window.toggleSidebar = toggleSidebar;
window.navigate = navigate;
window.toggleNavExpand = toggleNavExpand;
window.setReportDate = setReportDate;
window.renderPage = renderPage;
window.dcSetStart = dcSetStart;
window.dcSetEnd = dcSetEnd;
window.dcApply = dcApply;
window.effectSetDim = effectSetDim;
window.orderSearch = orderSearch;
window.orderPage = orderPage;
window.showChannelDetail = showChannelDetail;
window.kcStart = kcStart;
window.kcEnd = kcEnd;
window.kcApply = kcApply;
window.kcSort = kcSort;
window.kcSearch = kcSearch;
window.kcOpenPlan = kcOpenPlan;
window.kcPlanTab = kcPlanTab;
window.kcOpenEffect = kcOpenEffect;
window.kwSearch = kwSearch;
window.kwSort = kwSort;
window.kwApply = kwApply;
window.kwPage = kwPage;
window.dmpCategory = dmpCategory;
window.dmpSort = dmpSort;
window.dmpApply = dmpApply;
window.dmpPage = dmpPage;
window.skuToggle = skuToggle;
window.skuClear = skuClear;
window.autoJump = autoJump;
window.autoKind = autoKind;
window.autoStatus = autoStatus;
window.autoSearch = autoSearch;
window.autoSort = autoSort;
window.autoPage = autoPage;
window.autoReset = autoReset;
window.autoToggle = autoToggle;
// ===================== v1.6.2：检查更新（只读展示，下载走浏览器默认目录） =====================
async function checkUpdate() {
  openModal('检查更新', '<div class="legacy-loading">正在读取更新器状态…</div>');
  let d;
  try {
    d = await api('/api/update/status');
  } catch (e) {
    openModal('检查更新', emptyBox('读取失败', esc(e.message || '无法读取更新器状态')));
    return;
  }
  const resultText = {
    updated: '已自动更新',
    'up-to-date': '已是最新',
    error: '更新失败',
    disabled: '已停用',
    'not-configured': '未配置更新源',
    never: '尚未检查'
  }[d.lastResult] || d.lastResult || '尚未检查';
  let html = '<div class="panel"><div class="panel-body" style="font-size:13px;line-height:2;">' +
    '当前版本：<b>v' + esc(d.current) + '</b><br>' +
    '更新源：' + (d.configured ? '<b>' + esc(d.feedHost || '已配置') + '</b>' : '<span style="color:var(--jd-red);">未配置</span>') +
    '<br>常驻更新器：' + (d.updaterInstalled ? '<b>已安装</b>' : '<span style="color:var(--jd-red);">未安装</span>') +
    (d.enabled ? '' : '（当前已停用）') +
    '<br>检查间隔：' + esc(String(d.intervalMinutes || 30)) + ' 分钟' +
    '<br>上次检查：' + (d.lastCheck ? esc(String(d.lastCheck).replace('T', ' ').slice(0, 19)) : '从未') +
    '<br>上次结果：<b>' + esc(resultText) + '</b>' +
    (d.latestVersion ? '（源最新 v' + esc(String(d.latestVersion).replace(/^v/i, '')) + '）' : '') +
    (d.lastMessage ? '<br>说明：' + esc(d.lastMessage) : '') +
    '</div></div>';

  if (!d.configured) {
    html += emptyBox('未配置更新源',
      '常驻更新器已就绪，但还没有填写 feedUrl，因此不会自动拉包。<br><br>' +
      '配置文件：<code>' + esc(d.configPath || '') + '</code><br>' +
      '填入：<code>{"feedUrl":"https://你的地址/jzt/update.json","token":"","channel":"stable","intervalMinutes":30,"enabled":true}</code><br><br>' +
      '保存后下一次计划任务（或双击「更新器.exe」）即开始检查；本页不自行下载。');
  } else if (!d.updaterInstalled) {
    html += emptyBox('常驻更新器未安装',
      '已有更新源配置，但安装目录缺少 updater.ps1 / 计划任务。<br><br>' +
      '请解压 updater 安装包，运行 <code>install-updater.ps1</code> 完成一次安装；安装后本页只读取状态，不再自行下载。');
  }
  if (d.needsAttention) {
    html += '<div class="alert alert-danger">上次自动更新失败，下一次启动会再次提示。日志：<code>' +
      esc(d.logPath || '') + '</code>' + (d.backupPath ? '<br>已保留备份：<code>' + esc(d.backupPath) + '</code>' : '') + '</div>';
  }
  html += '<p class="legacy-muted" style="margin-top:12px;">自动更新由计划任务 JztUpdater 在登录时与每 30 分钟执行；' +
    '本页只展示 updater-status.json 的结果，不在浏览器内下载或覆盖文件。</p>';
  openModal('检查更新', html);
}

window.checkUpdate = checkUpdate;

window.autoToggleAt = autoToggleAt;
window.autoToggleAll = autoToggleAll;
window.autoPreview = autoPreview;
window.autoPreviewAt = autoPreviewAt;
window.autoConfirm = autoConfirm;
window.autoEditAt = autoEditAt;
window.autoEditSave = autoEditSave;
window.autoRejectAt = autoRejectAt;
window.autoRestoreAt = autoRestoreAt;
window.openModal = openModal;
window.closeModal = closeModal;
window.openDrawer = openDrawer;
window.closeDrawer = closeDrawer;
window.dcAccDim = dcAccDim;
window.dcAccCol = dcAccCol;
window.dcAccToggleCols = dcAccToggleCols;
window.dcAccToggleRow = dcAccToggleRow;
window.dcAccExport = dcAccExport;
window.effectAll = effectAll;
window.effectExport = effectExport;
window.dmpOpenDetail = dmpOpenDetail;
window.kwOpenDetail = kwOpenDetail;
window.skuOpenDetail = skuOpenDetail;
window.skuOpenCreative = skuOpenCreative;
window.insightSet = insightSet;
window.insightJump = insightJump;
window.init = init;

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
