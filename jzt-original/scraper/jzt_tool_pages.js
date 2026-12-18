// ===== 京准通后台 1:1 模板渲染函数 =====

function jztMoney(v) { return '¥' + ((v || 0)).toFixed(2); }
function jztNum(n) { return (n || 0).toLocaleString('zh-CN'); }
function jztPct(n) { return (n || 0).toFixed(2) + '%'; }
function jztThumb(name) {
  // 使用占位色块+首字作为商品主图，避免外部图片失效
  return `<div class="plan-thumb" style="display:flex;align-items:center;justify-content:center;color:#999;font-size:12px;background:#f5f5f5;">${(name||'').slice(0,1)}</div>`;
}
function jztThumbSm(name) { return `<div class="plan-thumb plan-thumb-sm" style="display:flex;align-items:center;justify-content:center;color:#999;font-size:10px;background:#f5f5f5;">${(name||'').slice(0,1)}</div>`; }

// 顶部 6 指标卡片
function renderJztKpiRow(kpis) {
  if (!kpis || kpis.length === 0) return '';
  return `<div class="jzt-kpi-row">${kpis.map(k => `
    <div class="jzt-kpi-item">
      <div class="jzt-kpi-label">${k.label || ''}</div>
      <div class="jzt-kpi-value ${k.trend === 'up' ? 'up' : (k.trend === 'down' ? 'down' : '')}">${k.value}</div>
      <div class="jzt-kpi-compare">对比：${k.compare || '-'}</div>
    </div>`).join('')}</div>`;
}

// 工具栏
function renderJztToolbar(cfg) {
  const createLabel = cfg.createLabel || '+ 新建计划';
  const autoRule = cfg.showAutoRule !== false ? `<button class="jzt-btn-white" onclick="showAutoRule('${cfg.pageId}')">自动规则</button>` : '';
  const budgetShare = cfg.showBudgetShare !== false ? `<button class="jzt-btn-white" onclick="showBudgetShare('${cfg.pageId}')">预算共享组</button>` : '';
  const statusSel = cfg.statusFilter !== false ? `<select class="jzt-select" id="${cfg.pageId}-status"><option>全部计划状态</option><option>有效</option><option>暂停中</option><option>已下线</option></select>` : '';
  const searchPlaceholder = cfg.searchPlaceholder || '请输入计划名称';
  const extraLeft = cfg.toolbarLeft || '';
  const extraRight = cfg.toolbarRight || '';
  return `
    <div class="jzt-toolbar">
      <button class="jzt-btn-red" onclick="${cfg.createHandler || 'toast(\'新建功能开发中\')'}">${createLabel}</button>
      ${autoRule}
      ${budgetShare}
      ${extraLeft}
      <span class="spacer"></span>
      ${statusSel}
      <input class="jzt-search" placeholder="${searchPlaceholder}" id="${cfg.pageId}-search">
      <button class="jzt-btn-icon" title="列设置">⚙</button>
      <button class="jzt-btn-icon" title="下载">⬇</button>
      <button class="jzt-btn-icon" title="刷新" onclick="refreshPage('${cfg.pageId}')">↻</button>
      ${extraRight}
    </div>`;
}

// 二级 Tab
function renderJztSubTabs(tabs, active, handler, pageId) {
  return `<div class="jzt-sub-tabs">${tabs.map(t => `
    <div class="jzt-sub-tab ${active === t.key ? 'active' : ''}" onclick="${handler}('${pageId}', '${t.key}')">${t.label}</div>`).join('')}</div>`;
}

// 分页
function renderJztPagination(totalText) {
  return `<div class="jzt-pagination">
    <span>共 ${totalText || '10'} 条</span>
    <select><option>10条/页</option><option>20条/页</option><option>50条/页</option></select>
    <button class="jzt-btn-white btn-sm">上一页</button>
    <button class="jzt-btn-red btn-sm" style="padding:4px 10px;">1</button>
    <button class="jzt-btn-white btn-sm">2</button>
    <button class="jzt-btn-white btn-sm">3</button>
    <button class="jzt-btn-white btn-sm">下一页</button>
    <span>跳至 <input value="1"> 页</span>
  </div>`;
}

// 操作按钮组
function jztOpGroup(planId, cfg) {
  const extra = cfg.opExtra || '';
  return `<div class="op-group">
    <span class="op-link" onclick="editPlan(${planId})">编辑</span><span class="op-divider">|</span>
    <span class="op-link" onclick="showPlanTrend(${planId})">趋势</span><span class="op-divider">|</span>
    <span class="op-link" onclick="showPlanEffect(${planId})">报表</span><span class="op-divider">|</span>
    <span class="op-link" onclick="copyPlan(${planId})">复制</span><span class="op-divider">|</span>
    <span class="op-link" onclick="togglePlan(${planId})">暂停</span><span class="op-divider">|</span>
    <span class="op-link" onclick="addPlanToStrategy(${planId})">策略</span><span class="op-divider">|</span>
    <div class="op-more" id="opm-${planId}">
      <span class="op-link" onclick="toggleOpMore(${planId})">更多</span>
      <div class="op-more-menu" id="opm-menu-${planId}">
        <div onclick="topPlan(${planId});toggleOpMore(${planId})">置顶</div>
        <div onclick="deletePlan(${planId});toggleOpMore(${planId})">删除</div>
        <div onclick="showPlanLog(${planId});toggleOpMore(${planId})">操作日志</div>
      </div>
    </div>
    ${extra}
  </div>`;
}
function toggleOpMore(planId) {
  const menu = document.getElementById('opm-menu-' + planId);
  if (!menu) return;
  const showing = menu.classList.contains('show');
  document.querySelectorAll('.op-more-menu').forEach(m => m.classList.remove('show'));
  if (!showing) menu.classList.add('show');
}
function refreshPage(pageId) { toast('数据已刷新', 'success'); navigate(currentPage); }

// 状态开关
function jztStatusSwitch(planId, status) {
  const checked = status === 'running' || status === '有效' ? 'checked' : '';
  const label = status === 'running' || status === '有效' ? '有效' : (status === 'paused' ? '暂停中' : status);
  return `<label class="switch" title="点击切换状态"><input type="checkbox" ${checked} onchange="togglePlan(${planId})"><span class="slider"></span></label><span class="status-text" style="margin-left:6px;">${label}</span>`;
}

// 诊断建议标签
function jztDiagnosis(txt) {
  if (!txt || txt === '-' || txt === '暂无建议') return `<span class="diag-tag">-</span>`;
  if (txt.includes('优化')) return `<span class="diag-tag diag-warn">⚠ ${txt}</span>`;
  if (txt.includes('异常') || txt.includes('失败')) return `<span class="diag-tag diag-err">✖ ${txt}</span>`;
  return `<span class="diag-tag diag-ok">✓ ${txt}</span>`;
}

// 表格渲染
function renderJztTable(columns, rows, opts) {
  opts = opts || {};
  if (!rows || rows.length === 0) {
    return `<div class="text-center" style="padding:60px;color:var(--text-secondary);">暂无数据</div>`;
  }
  let html = `<table class="jzt-table"><thead><tr>`;
  columns.forEach(c => {
    const sort = c.sort ? `class="sortable" onclick="toggleColumnSort('${c.key}')"` : '';
    html += `<th ${sort}>${c.title}</th>`;
  });
  html += `</tr></thead><tbody>`;
  if (opts.summary) {
    html += `<tr class="summary-row">${columns.map(c => `<td>${opts.summary[c.key] !== undefined ? opts.summary[c.key] : ''}</td>`).join('')}</tr>`;
  }
  rows.forEach((r, idx) => {
    const selected = opts.selectedId === r.id ? 'selected' : '';
    const click = opts.selectable ? `onclick="selectPlan(${r.id})"` : '';
    html += `<tr class="${selected}" ${click} data-plan-id="${r.id || idx}">`;
    columns.forEach(c => {
      const v = c.render ? c.render(r, r[c.key], c) : (r[c.key] !== undefined ? r[c.key] : '');
      html += `<td>${v}</td>`;
    });
    html += `</tr>`;
  });
  html += `</tbody></table>`;
  return html;
}

// 通用页面
function renderJztToolPage(content, cfg) {
  const pageId = cfg.pageId;
  const plans = cfg.plans || [];
  const defaultPlan = plans.length > 0 ? plans[0] : null;
  if (defaultPlan && !selectedPlanId) selectedPlanId = defaultPlan.id;
  const activePlan = findPlan(selectedPlanId) || defaultPlan;
  const activeSub = cfg.activeSubTab || 'plan';

  content.innerHTML = `
    <div class="jzt-page-header">
      <div class="jzt-page-title">${cfg.title}</div>
      <div class="jzt-page-subtitle">${cfg.subtitle || ''}</div>
    </div>

    <div class="jzt-section-tabs">
      <div class="jzt-section-tab active">整体数据</div>
      <div class="jzt-section-tab">优化建议${cfg.suggestBadge ? '<span class="badge">'+cfg.suggestBadge+'</span>' : ''}</div>
    </div>

    ${cfg.topBanner || ''}
    ${renderJztKpiRow(cfg.kpis)}

    ${cfg.subTabs ? renderJztSubTabs(cfg.subTabs, activeSub, 'switchJztSubTab', pageId) : ''}
    ${renderJztToolbar(cfg)}

    <div class="jzt-table-wrap">
      ${renderJztTable(cfg.columns, cfg.rows, { summary: cfg.summary, selectable: cfg.selectable !== false, selectedId: activePlan ? activePlan.id : null })}
      ${renderJztPagination(cfg.rows.length)}
    </div>

    ${cfg.hasDetail !== false && activePlan ? renderJztDetailPanel(activePlan, cfg.detailTabs || defaultDetailTabs(activePlan), cfg) : ''}
  `;

  setTimeout(() => {
    if (activePlan && typeof drawQuanzhanDetailChart === 'function') drawQuanzhanDetailChart(activePlan);
  }, 50);
}

function defaultDetailTabs(plan) {
  return [
    { key: 'units', label: '单元' },
    { key: 'creative', label: '创意' },
    { key: 'keyword', label: '关键词' },
    { key: 'crowd', label: '人群' },
    { key: 'product', label: '商品定向' },
    { key: 'productCreative', label: '商品创意明细' }
  ];
}

function renderJztDetailPanel(plan, tabs, cfg) {
  const activeTab = promoTabs[plan.id] || 'units';
  return `
    <div class="jzt-detail-panel" id="promoDetail-${plan.id}">
      <div class="jzt-detail-header">
        <div><strong>推广计划：${plan.name}</strong> <span class="text-muted">ID: ${plan.planId || plan.id}</span></div>
        <div>
          <select onchange="selectPlan(parseInt(this.value)); navigate(currentPage);" style="padding:4px 8px;border:1px solid #d9d9d9;border-radius:4px;font-size:12px;min-width:180px;">
            ${(cfg.plans || []).map(p => `<option value="${p.id}" ${p.id === plan.id ? 'selected' : ''}>${p.name}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="jzt-detail-body">
        <div class="jd-tabs mb-16" id="promoTabs-${plan.id}">
          ${tabs.map(t => `<div class="jd-tab ${activeTab === t.key ? 'active' : ''}" data-tab="${t.key}" onclick="switchPromotionTab(${plan.id}, '${t.key}')">${t.label}</div>`).join('')}
        </div>
        <div id="promoBody-${plan.id}">${renderPromotionBody(plan, activeTab)}</div>
      </div>
    </div>`;
}

function switchJztSubTab(pageId, tab) {
  jztSubTabState[pageId] = tab;
  navigate(currentPage);
}
let jztSubTabState = {};

function toggleColumnSort(key) { toast('按 ' + key + ' 排序', 'info'); }

// ===== 数据增强：为现有 plan 补京准通字段 =====
function enrichPlan(p, sceneCfg) {
  const stagePool = ['冷启期', '常规期', '学习期', '稳定期'];
  const boostPool = ['智能补贴券：已开启', '一键起量：暂不支持', '智能调价：已开启'];
  const diagnosisPool = ['暂无建议', '单元需优化', '计划需优化', '关键词需补充', '人群需优化'];
  return Object.assign({}, p, {
    planId: p.id.toString().padStart(15, '0'),
    thumb: jztThumb(p.name),
    mode: p.mode || (Math.random() > 0.5 ? '普通推广' : '套餐包'),
    stage: p.stage || stagePool[Math.floor(Math.random() * stagePool.length)],
    boostTool: p.boostTool || boostPool[Math.floor(Math.random() * boostPool.length)],
    diagnosis: p.diagnosis || diagnosisPool[Math.floor(Math.random() * diagnosisPool.length)],
    validPeriod: p.validPeriod || ('起：' + (p.start || '2026-01-01') + ' 止：' + (p.end || '不限')),
    timeRange: p.timeRange || '全日程 | 70%',
    bidSetting: p.bidSetting || ('目标成交投产比：' + (p.goalRoi || 3.0)),
    addRate: p.addRate || (Math.random() * 20).toFixed(2),
    totalOrderRows: p.totalOrderRows || Math.floor((p.orders || 0) * 1.2),
    totalOrderAmount: p.totalOrderAmount || (p.gmv || 0) * 1.1,
    directOrderRows: p.directOrderRows || Math.floor((p.orders || 0) * 0.7),
    directOrderAmount: p.directOrderAmount || (p.gmv || 0) * 0.75,
    indirectOrderRows: p.indirectOrderRows || Math.floor((p.orders || 0) * 0.5),
    indirectOrderAmount: p.indirectOrderAmount || (p.gmv || 0) * 0.35,
    cpm: p.cpm || ((p.spent || 0) / Math.max(p.imp || 1, 1) * 1000).toFixed(2),
    newCustRange: p.newCustRange || '品牌名称：Teenie Weenie'
  });
}

// ===== 全站营销 =====
function renderQuanzhan(content) {
  const isLive = API.state.mode === 'live' && L.data.synced;
  const qzData = isLive && L.data.quanzhan.length > 0 ? L.data.quanzhan : M.plans.filter(p => p.product === 'quanzhan');
  const allQz = isLive ? [...qzData, ...L.data.plans.filter(p => p.product === 'quanzhan')] : qzData;
  const rawPlans = [...new Map(allQz.map(p => [p.name, p])).values()];
  const plans = rawPlans.map(p => enrichPlan(p, {}));

  const totalSpent = plans.reduce((s, p) => s + (p.spent || 0), 0);
  const totalImp = plans.reduce((s, p) => s + (p.imp || 0), 0);
  const totalClick = plans.reduce((s, p) => s + (p.click || 0), 0);
  const totalGmv = plans.reduce((s, p) => s + (p.gmv || 0), 0);
  const ctr = totalImp > 0 ? totalClick / totalImp * 100 : 0;
  const cpm = totalImp > 0 ? totalSpent / totalImp * 1000 : 0;
  const cpc = totalClick > 0 ? totalSpent / totalClick : 0;

  const cfg = {
    pageId: 'quanzhan',
    title: '全站营销',
    subtitle: '覆盖京东全站流量，打破流量边界。仅需设置日预算及目标成交投产比，系统自动托管优化。',
    suggestBadge: 1,
    kpis: [
      { label: '花费', value: jztMoney(totalSpent), compare: jztMoney(totalSpent * 1.2), trend: 'up' },
      { label: '展现数', value: jztNum(totalImp), compare: jztNum(totalImp * 0.9) },
      { label: '点击数', value: jztNum(totalClick), compare: jztNum(totalClick * 0.85) },
      { label: '点击率(%)', value: jztPct(ctr), compare: jztPct(ctr * 0.95) },
      { label: '千次展现成本', value: jztMoney(cpm), compare: jztMoney(cpm * 1.05) },
      { label: '平均点击成本', value: jztMoney(cpc), compare: jztMoney(cpc * 1.1) }
    ],
    subTabs: [{ key: 'plan', label: '计划' }, { key: 'product', label: '商品' }],
    activeSubTab: jztSubTabState['quanzhan'] || 'plan',
    createLabel: '+ 新建单品推广',
    createHandler: 'createQuanzhanPlan()',
    showBudgetShare: false,
    statusFilter: true,
    searchPlaceholder: '输入SPU ID',
    plans: plans,
    rows: plans,
    columns: [
      { title: '<input type="checkbox">', key: 'checkbox', render: () => '<input type="checkbox">' },
      { title: '推广', key: 'name', render: r => `<div class="plan-cell">${r.thumb}<div class="plan-info"><div class="plan-name">${r.name}</div><div class="plan-id">SPU ID：${r.planId}</div></div></div>` },
      { title: '操作', key: 'op', render: r => jztOpGroup(r.id, {}) },
      { title: '状态', key: 'status', render: r => jztStatusSwitch(r.id, r.status) },
      { title: '诊断建议', key: 'diagnosis', render: r => jztDiagnosis(r.diagnosis) },
      { title: '创建时间', key: 'start', render: r => r.start || '-' },
      { title: '日预算', key: 'budget', render: r => jztMoney(r.budget || 0) },
      { title: '出价方式', key: 'bidSetting', render: r => r.bidSetting },
      { title: '提升工具', key: 'boostTool', render: r => `<span style="color:var(--jd-red);font-size:11px;">• ${r.boostTool}</span>` },
      { title: '花费', key: 'spent', sort: true, render: r => jztMoney(r.spent || 0) },
      { title: '全站投产比', key: 'roi', render: r => (r.roi || 0).toFixed(2) }
    ],
    summary: { name: '汇总共' + plans.length + '条推广', spent: jztMoney(totalSpent), roi: (totalGmv / Math.max(totalSpent, 1)).toFixed(2) }
  };
  renderJztToolPage(content, cfg);
}

// ===== 快车各子页面 =====
function renderKuaiche(content, pageId) {
  const sceneMap = {
    'kc-goods-keyword': { scene: '商品-关键词', title: '商品推广 · 关键词投放', subtitle: '精准定向的竞价推广工具，投放站内搜索广告资源。支持成交/加购/自定义投放目标。', original: '搜索快车-商品推广' },
    'kc-goods-smart': { scene: '商品-智能化', title: '商品推广 · 智能化投放', subtitle: '单品智能化推广计划，系统智能探索付费流量。支持套餐包和普通推广两种模式。', original: '智能投放-爆款推广' },
    'kc-goods-crowd': { scene: '商品-人群', title: '商品推广 · 人群投放', subtitle: '以商品为主体，整合推荐全链路资源，通过目标人群投放实现精准触达。', original: '推荐广告-商品推广' },
    'kc-goods-shopall': { scene: '全店推广', title: '商品推广 · 全店推广', subtitle: '全店智能优选SKU进行投放，系统自动选品、自动出价，最大化店铺引流与转化。', original: '智能投放-全店推广', topBanner: renderShopallBanner() },
    'kc-goods-newprod': { scene: '新品推广', title: '商品推广 · 新品推广', subtitle: '帮助新品快速冷启动，系统智能匹配定向与出价策略，缩短新品成长周期。', original: '智能投放-新品推广' },
    'kc-goods-newcust': { scene: '新客转化', title: '商品推广 · 新客转化', subtitle: '优化新客获取成本，自定义新客范围，系统智能获取高价值新客。', original: '智能投放-新客推广' },
    'kc-shop-top': { scene: '顶部店铺', title: '店铺推广 · 顶部店铺（京选店铺）', subtitle: '搜索结果页顶部黄金位置，按CPM计费，锁定核心搜索曝光资源。', original: '搜索快车-京选店铺' },
    'kc-shop-belt': { scene: '腰带店铺', title: '店铺推广 · 腰带店铺', subtitle: '搜索结果页第20位穿插展示，自动抓取GMV较高的3个单品SKU。', original: '搜索-腰带店铺' },
    'kc-campaign-normal': { scene: '常规活动', title: '活动推广 · 常规活动', subtitle: '以自建活动页为主体，覆盖购物前/中流量包，按CPC计费。', original: '推荐广告-自定义活动' },
    'kc-campaign-theme': { scene: '主题活动', title: '活动推广 · 主题活动', subtitle: '系统生成智能活动页，智能选品、智能出价，覆盖同品渗透+跨品拉新流量。', original: '推荐广告-主题活动' },
    'kc-content-live': { scene: '直播引流', title: '内容推广 · 直播引流', subtitle: '为直播间引流，覆盖推荐场域购物前/中资源位，支持直播切片及实况功能。', original: '内容广告-直播推广' },
    'kc-content-video': { scene: '视频引流', title: '内容推广 · 视频引流', subtitle: '以视频内容为主体，覆盖推荐场域+逛频道资源位，按CPC计费。', original: '内容广告-视频推广' }
  };
  const cfg0 = sceneMap[pageId];
  if (!cfg0) { content.innerHTML = '<div class="panel"><div class="panel-body text-center"><h3>请从左侧菜单选择具体快车投放场景</h3></div></div>'; return; }

  const sourceMap = {
    'kc-goods-keyword': ['kuaiche'], 'kc-goods-smart': ['zhineng'], 'kc-goods-crowd': ['tuijian'],
    'kc-goods-shopall': ['zhineng'], 'kc-goods-newprod': ['zhineng'], 'kc-goods-newcust': ['zhineng'],
    'kc-shop-top': ['kuaiche'], 'kc-shop-belt': ['kuaiche'],
    'kc-campaign-normal': ['kuaiche', 'tuijian'], 'kc-campaign-theme': ['kuaiche', 'tuijian'],
    'kc-content-live': ['kuaiche', 'tuijian'], 'kc-content-video': ['kuaiche', 'tuijian']
  };
  const isLive = API.state.mode === 'live' && L.data.synced;
  const allPlans = isLive && L.data.plans.length > 0 ? L.data.plans : M.plans;
  const sources = sourceMap[pageId] || ['kuaiche'];
  const rawPlans = allPlans.filter(p => sources.includes(p.product) && p.scene === cfg0.scene);
  const plans = rawPlans.map(p => enrichPlan(p, cfg0));

  const isShopall = pageId === 'kc-goods-shopall';
  const isNewcust = pageId === 'kc-goods-newcust';
  const isNewprod = pageId === 'kc-goods-newprod';
  const isCampaign = pageId.startsWith('kc-campaign-');

  const totalSpent = plans.reduce((s, p) => s + (p.spent || 0), 0);
  const totalImp = plans.reduce((s, p) => s + (p.imp || 0), 0);
  const totalClick = plans.reduce((s, p) => s + (p.click || 0), 0);
  const totalOrders = plans.reduce((s, p) => s + (p.orders || 0), 0);
  const totalGmv = plans.reduce((s, p) => s + (p.gmv || 0), 0);
  const ctr = totalImp > 0 ? totalClick / totalImp * 100 : 0;
  const cpm = totalImp > 0 ? totalSpent / totalImp * 1000 : 0;
  const cpc = totalClick > 0 ? totalSpent / totalClick : 0;
  const roi = totalSpent > 0 ? totalGmv / totalSpent : 0;

  const commonCols = [
    { title: '<input type="checkbox">', key: 'checkbox', render: () => '<input type="checkbox">' },
    { title: '推广计划', key: 'name', render: r => `<div class="plan-cell">${r.thumb}<div class="plan-info"><div class="plan-name">${r.name}</div><div class="plan-id">ID：${r.planId} · 模式：${r.mode} · 阶段：${r.stage}</div></div></div>` },
    { title: '操作', key: 'op', render: r => jztOpGroup(r.id, {}) },
    { title: '诊断建议', key: 'diagnosis', render: r => jztDiagnosis(r.diagnosis) },
    { title: '状态', key: 'status', render: r => jztStatusSwitch(r.id, r.status) },
    { title: '日预算', key: 'budget', render: r => jztMoney(r.budget || 0) },
    { title: '有效期', key: 'validPeriod', render: r => r.validPeriod },
    { title: '时段|实时折扣系数', key: 'timeRange', render: r => r.timeRange },
    { title: '花费', key: 'spent', sort: true, render: r => jztMoney(r.spent || 0) },
    { title: '投产比', key: 'roi', render: r => (r.roi || 0).toFixed(2) },
    { title: '总加购数', key: 'orders', render: r => jztNum(Math.floor((r.orders || 0) * 1.3)) },
    { title: '加购率(%)', key: 'addRate', render: r => jztPct(r.addRate) },
    { title: '点击率(%)', key: 'ctr', render: r => jztPct(r.ctr) },
    { title: '平均点击成本', key: 'cpc', render: r => jztMoney(r.cpc || 0) },
    { title: '展现数', key: 'imp', render: r => jztNum(r.imp || 0) },
    { title: '点击数', key: 'click', render: r => jztNum(r.click || 0) },
    { title: '总订单行', key: 'totalOrderRows', render: r => jztNum(r.totalOrderRows || 0) },
    { title: '总订单金额', key: 'totalOrderAmount', render: r => jztMoney(r.totalOrderAmount || 0) }
  ];

  const newcustCols = [
    { title: '<input type="checkbox">', key: 'checkbox', render: () => '<input type="checkbox">' },
    { title: '推广计划', key: 'name', render: r => `<div class="plan-cell">${r.thumb}<div class="plan-info"><div class="plan-name">${r.name}</div><div class="plan-id">ID：${r.planId}</div></div></div>` },
    { title: '操作', key: 'op', render: r => jztOpGroup(r.id, {}) },
    { title: '状态', key: 'status', render: r => jztStatusSwitch(r.id, r.status) },
    { title: '诊断建议', key: 'diagnosis', render: r => jztDiagnosis(r.diagnosis) },
    { title: '预算', key: 'budget', render: r => jztMoney(r.budget || 0) },
    { title: '出价设置', key: 'bidSetting', render: r => r.bidSetting },
    { title: '推广时间', key: 'validPeriod', render: r => r.validPeriod },
    { title: '提升工具', key: 'boostTool', render: r => `<span style="color:var(--jd-red);font-size:11px;">• ${r.boostTool}</span>` },
    { title: '新客范围', key: 'newCustRange', render: r => r.newCustRange },
    { title: '成交成本', key: 'cpc', render: r => jztMoney(r.cpc || 0) },
    { title: '花费', key: 'spent', sort: true, render: r => jztMoney(r.spent || 0) },
    { title: '投产比', key: 'roi', render: r => (r.roi || 0).toFixed(2) }
  ];

  const newprodCols = [
    { title: '<input type="checkbox">', key: 'checkbox', render: () => '<input type="checkbox">' },
    { title: '推广计划', key: 'name', render: r => `<div class="plan-cell">${r.thumb}<div class="plan-info"><div class="plan-name">${r.name}</div><div class="plan-id">ID：${r.planId} · 阶段：${r.stage}</div></div></div>` },
    { title: '操作', key: 'op', render: r => jztOpGroup(r.id, {}) },
    { title: '诊断建议', key: 'diagnosis', render: r => jztDiagnosis(r.diagnosis) },
    { title: '预算', key: 'budget', render: r => jztMoney(r.budget || 0) },
    { title: '出价设置', key: 'bidSetting', render: r => r.bidSetting },
    { title: '推广时间', key: 'validPeriod', render: r => r.validPeriod },
    { title: '提升工具', key: 'boostTool', render: r => `<span style="color:var(--jd-red);font-size:11px;">• ${r.boostTool}</span>` },
    { title: '花费', key: 'spent', sort: true, render: r => jztMoney(r.spent || 0) },
    { title: '投产比', key: 'roi', render: r => (r.roi || 0).toFixed(2) }
  ];

  const shopallCols = [
    { title: '<input type="checkbox">', key: 'checkbox', render: () => '<input type="checkbox">' },
    { title: '商品', key: 'name', render: r => `<div class="plan-cell">${r.thumb}<div class="plan-info"><div class="plan-name">${r.name}</div><div class="plan-id">SKU ID：${r.planId}</div></div></div>` },
    { title: '花费', key: 'spent', sort: true, render: r => jztMoney(r.spent || 0) },
    { title: '投产比', key: 'roi', render: r => (r.roi || 0).toFixed(2) },
    { title: '总加购数', key: 'orders', render: r => jztNum(Math.floor((r.orders || 0) * 1.3)) },
    { title: '点击率(%)', key: 'ctr', render: r => jztPct(r.ctr) },
    { title: '平均点击成本', key: 'cpc', render: r => jztMoney(r.cpc || 0) },
    { title: '展现数', key: 'imp', render: r => jztNum(r.imp || 0) },
    { title: '点击数', key: 'click', render: r => jztNum(r.click || 0) },
    { title: '直接订单行', key: 'directOrderRows', render: r => jztNum(r.directOrderRows || 0) },
    { title: '直接订单金额', key: 'directOrderAmount', render: r => jztMoney(r.directOrderAmount || 0) },
    { title: '间接订单行', key: 'indirectOrderRows', render: r => jztNum(r.indirectOrderRows || 0) },
    { title: '间接订单金额', key: 'indirectOrderAmount', render: r => jztMoney(r.indirectOrderAmount || 0) }
  ];

  const cfg = {
    pageId: pageId,
    title: cfg0.title,
    subtitle: cfg0.subtitle + '（原产品线：' + cfg0.original + '）',
    suggestBadge: isShopall ? 1 : 2,
    topBanner: cfg0.topBanner || '',
    kpis: [
      { label: '花费', value: jztMoney(totalSpent), compare: jztMoney(totalSpent * 1.2), trend: 'up' },
      { label: '展现数', value: jztNum(totalImp), compare: jztNum(totalImp * 0.9) },
      { label: '点击数', value: jztNum(totalClick), compare: jztNum(totalClick * 0.85) },
      { label: '点击率(%)', value: jztPct(ctr), compare: jztPct(ctr * 0.95) },
      { label: '千次展现成本', value: jztMoney(cpm), compare: jztMoney(cpm * 1.05) },
      { label: '平均点击成本', value: jztMoney(cpc), compare: jztMoney(cpc * 1.1) }
    ],
    subTabs: isShopall ? [{ key: 'product', label: '商品' }] : (isNewcust ? [{ key: 'plan', label: '计划' }, { key: 'product', label: '商品' }] : [{ key: 'plan', label: '计划' }, { key: 'unit', label: '单元' }, { key: 'creative', label: '创意' }, { key: 'flow', label: isCampaign ? '流量包' : '流量包' }, { key: 'crowd', label: '人群' }, { key: 'product', label: '商品定向' }]),
    activeSubTab: jztSubTabState[pageId] || (isShopall ? 'product' : 'plan'),
    createLabel: isShopall ? '全部品类出价' : '+ 新建计划',
    createHandler: isShopall ? 'showShopallBidSetting()' : "createKcPlan('" + cfg0.scene + "')",
    showBudgetShare: !isShopall,
    statusFilter: true,
    searchPlaceholder: isShopall ? '输入SKU ID/ID' : '请输入计划名称',
    plans: plans,
    rows: plans,
    columns: isShopall ? shopallCols : (isNewcust ? newcustCols : (isNewprod ? newprodCols : commonCols)),
    hasDetail: !isShopall,
    summary: { name: '汇总共' + plans.length + '条计划', spent: jztMoney(totalSpent), roi: roi.toFixed(2) }
  };
  renderJztToolPage(content, cfg);
}

// 全店推广 banner
function renderShopallBanner() {
  return `
    <div class="shopall-banner">
      <div class="shopall-banner-left">
        <div>
          <div class="shopall-banner-title">全店极速推广中</div>
          <div class="shopall-banner-desc">保持充足预算和合理出价帮您持续获量</div>
        </div>
      </div>
      <div class="shopall-setting">
        <div class="shopall-setting-item">
          <div class="shopall-setting-label">全店日预算</div>
          <div class="shopall-setting-value">5000<span class="shopall-setting-edit" onclick="editShopallBudget()">✎</span></div>
        </div>
        <div class="shopall-setting-item">
          <div class="shopall-setting-label">出价方式</div>
          <div class="shopall-setting-value" style="font-size:14px;">点击成本：0.4<span class="shopall-setting-edit" onclick="editShopallBid()">✎</span></div>
        </div>
      </div>
      <div style="position:relative;">
        <button class="jzt-btn-white" onclick="toggleShopallMore(this)">更多设置</button>
        <div class="op-more-menu" id="shopall-more-menu" style="top:110%;right:0;">
          <div onclick="showSpecialCategoryBid();toggleShopallMore()">特殊品类出价</div>
          <div onclick="showBlacklist();toggleShopallMore()">设置黑名单</div>
          <div onclick="showTimeSetting();toggleShopallMore()">时段设置</div>
          <div onclick="closeShopall();toggleShopallMore()">关闭全店推广</div>
        </div>
      </div>
    </div>`;
}
function toggleShopallMore() {
  const m = document.getElementById('shopall-more-menu'); if (!m) return;
  m.classList.toggle('show');
}
function showShopallBidSetting() { toast('全部品类出价设置', 'info'); }
function editShopallBudget() { toast('编辑全店日预算', 'info'); }
function editShopallBid() { toast('编辑点击成本出价', 'info'); }
function showSpecialCategoryBid() { showModal('scModal', renderSpecialCategoryModal()); }
function showBlacklist() { toast('设置黑名单', 'info'); }
function showTimeSetting() { toast('时段设置', 'info'); }
function closeShopall() { if (confirm('确定关闭全店推广？')) toast('全店推广已关闭', 'success'); }

function renderSpecialCategoryModal() {
  const rows = [
    { name: 'Teenie Weenie+女士西装/西服...', id: '711515+9711', bid: 0.2, suggest: '0.4~1.1', warn: '特殊品类出价不合理，严重影响投放效果，建议设置0.6' },
    { name: 'Teenie Weenie+手套', id: '711515+12027', bid: 0.2, suggest: '0.4~1.5', warn: '建议设置0.9' },
    { name: 'Teenie Weenie+女士羊毛衫', id: '711515+11999', bid: 0.2, suggest: '0.4~1.5', warn: '建议设置0.9' },
    { name: 'Teenie Weenie+时尚防晒衣', id: '711515+30786', bid: 0.6, suggest: '0.4~1.1', warn: '特殊品类出价不合理，严重影响投放效果，建议设置0.6' },
    { name: 'Teenie Weenie+女士风衣', id: '711515+9708', bid: 0.2, suggest: '0.4~1.5', warn: '建议设置0.9' }
  ];
  return `<div class="modal modal-wide">
    <div class="modal-header"><h3>特殊品类出价</h3><button class="btn-text" onclick="closeModal()">✕</button></div>
    <div class="modal-body">
      <p style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;">最多可设置100个特殊品类出价；未知品牌特殊出价不生效，请前往商家后台维护您的品牌信息。</p>
      <div style="display:flex;gap:10px;margin-bottom:12px;">
        <input class="jzt-search" placeholder="请输入目标SKU" style="flex:1;">
        <button class="jzt-btn-red">添加</button>
      </div>
      <div style="margin-bottom:10px;"><button class="jzt-btn-white">删除</button> <button class="jzt-btn-white">批量修改出价</button></div>
      <table class="jzt-table"><thead><tr><th><input type="checkbox"></th><th>特殊品类</th><th>出价(¥)</th><th>建议值</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td><input type="checkbox"></td><td><div class="plan-name">${r.name}</div><div class="plan-id">(${r.id})</div></td><td><input value="${r.bid}" style="width:60px;padding:4px;border:1px solid #d9d9d9;border-radius:4px;"></td><td><span style="color:var(--info);">${r.suggest}</span><div style="color:var(--jd-red);font-size:11px;">${r.warn}</div></td></tr>`).join('')}
      </tbody></table>
    </div>
    <div class="modal-footer"><button class="jzt-btn-white" onclick="closeModal()">取消</button><button class="jzt-btn-red" onclick="closeModal()">确定</button></div>
  </div>`;
}

// ===== 站外广告 =====
function renderZhanwai(content) {
  const isLive = API.state.mode === 'live' && L.data.synced;
  const rawPlans = isLive ? L.data.plans.filter(p => p.product === 'zhanwai') : M.plans.filter(p => p.product === 'zhanwai');
  const plans = rawPlans.map(p => enrichPlan(p, {}));
  const totalSpent = plans.reduce((s, p) => s + (p.spent || 0), 0);
  const totalImp = plans.reduce((s, p) => s + (p.imp || 0), 0);
  const totalClick = plans.reduce((s, p) => s + (p.click || 0), 0);
  const totalGmv = plans.reduce((s, p) => s + (p.gmv || 0), 0);
  const ctr = totalImp > 0 ? totalClick / totalImp * 100 : 0;
  const cpm = totalImp > 0 ? totalSpent / totalImp * 1000 : 0;
  const cpc = totalClick > 0 ? totalSpent / totalClick : 0;

  content.innerHTML = `
    <div class="zw-header">
      <div class="zw-header-nav">
        <a href="#">投放概况</a>
        <a href="#" class="active">推广管理</a>
        <a href="#">数据报表</a>
        <a href="#">资产</a>
        <a href="#">工具</a>
      </div>
      <div class="zw-header-right">
        <span>今日消耗：¥0.00</span>
        <span>账户余额：<span class="zw-balance">¥203,899.43</span></span>
        <button class="jzt-btn-red">设置自动托管，投放更省心</button>
      </div>
    </div>
    <div style="padding:24px;">
      <div class="jzt-page-header">
        <div class="jzt-page-title">站外广告 · 推广管理</div>
      </div>
      <div class="jzt-section-tabs">
        <div class="jzt-section-tab active">计划</div>
        <div class="jzt-section-tab">单元</div>
        <div class="jzt-section-tab">创意</div>
        <div class="jzt-section-tab">人群定向</div>
      </div>
      ${renderJztKpiRow([
        { label: '花费', value: jztMoney(totalSpent), compare: jztMoney(totalSpent * 1.1), trend: 'up' },
        { label: '展现数', value: jztNum(totalImp), compare: jztNum(totalImp * 0.95) },
        { label: '点击数', value: jztNum(totalClick), compare: jztNum(totalClick * 0.9) },
        { label: '点击率(%)', value: jztPct(ctr), compare: jztPct(ctr * 0.98) },
        { label: '平均点击成本', value: jztMoney(cpc), compare: jztMoney(cpc * 1.05) },
        { label: '千次展现成本', value: jztMoney(cpm), compare: jztMoney(cpm * 1.02) }
      ])}
      <div class="jzt-toolbar">
        <button class="jzt-btn-red" onclick="createProductPlan('zhanwai')">+ 新建计划</button>
        <button class="jzt-btn-white">批量操作</button>
        <select class="jzt-select"><option>全部筛选</option></select>
        <select class="jzt-select"><option>计划ID</option></select>
        <input class="jzt-search" placeholder="请输入计划ID">
        <select class="jzt-select"><option>计划状态</option></select>
        <select class="jzt-select"><option>计划操作状态</option></select>
        <span class="spacer"></span>
        <button class="jzt-btn-white">保存</button>
        <button class="jzt-btn-white">清空</button>
        <button class="jzt-btn-icon">⚙</button>
        <button class="jzt-btn-icon">⬇</button>
      </div>
      <div class="jzt-table-wrap">
        ${renderJztTable([
          { title: '<input type="checkbox">', key: 'checkbox', render: () => '<input type="checkbox">' },
          { title: '计划名称', key: 'name', render: r => `<div class="plan-cell">${r.thumb}<div class="plan-info"><div class="plan-name">${r.name}</div><div class="plan-id">ID：${r.planId}</div></div></div>` },
          { title: '操作', key: 'op', render: r => `<div class="op-group"><span class="op-link" onclick="editPlan(${r.id})">编辑</span><span class="op-divider">|</span><span class="op-link" onclick="copyPlan(${r.id})">复制</span><span class="op-divider">|</span><span class="op-link" onclick="showPlanEffect(${r.id})">分析</span><span class="op-divider">|</span><span class="op-link" onclick="deletePlan(${r.id})">删除</span><span class="op-divider">|</span><span class="op-link" onclick="addPlanToStrategy(${r.id})">策略</span></div>` },
          { title: '计划状态', key: 'status', render: r => jztStatusSwitch(r.id, r.status) },
          { title: '托管状态', key: 'trust', render: r => r.status === 'running' ? '<span class="tag tag-default">未托管</span>' : '<span class="tag tag-warning">暂停中</span>' },
          { title: '计划预算', key: 'budget', render: r => jztMoney(r.budget || 0) },
          { title: '花费', key: 'spent', sort: true, render: r => jztMoney(r.spent || 0) },
          { title: '投产比', key: 'roi', render: r => (r.roi || 0).toFixed(2) },
          { title: '总加购数', key: 'orders', render: r => jztNum(Math.floor((r.orders || 0) * 1.3)) },
          { title: '展现数', key: 'imp', render: r => jztNum(r.imp || 0) },
          { title: '点击数', key: 'click', render: r => jztNum(r.click || 0) },
          { title: '点击率(%)', key: 'ctr', render: r => jztPct(r.ctr) },
          { title: '平均点击成本', key: 'cpc', render: r => jztMoney(r.cpc || 0) },
          { title: '千次展现成本', key: 'cpm', render: r => jztMoney(r.cpm || 0) }
        ], plans, { selectable: true, selectedId: (plans[0] && plans[0].id) })}
        ${renderJztPagination(plans.length)}
      </div>
    </div>`;
}

// ===== 联盟 / 达人（简化版京准通风格） =====
function renderLianmeng(content) { renderSimpleJzt(content, 'lianmeng', '京东联盟', '按成交计费的站外推广方式，适合品牌拉新与爆款打造。'); }
function renderDaren(content) { renderSimpleJzt(content, 'daren', '达人营销', '通过达人内容种草，覆盖逛、短视频等内容场域。'); }

function renderSimpleJzt(content, product, title, subtitle) {
  const plans = M.plans.filter(p => p.product === product).map(p => enrichPlan(p, {}));
  const totalSpent = plans.reduce((s, p) => s + (p.spent || 0), 0);
  const totalGmv = plans.reduce((s, p) => s + (p.gmv || 0), 0);
  const roi = totalSpent > 0 ? totalGmv / totalSpent : 0;
  const cfg = {
    pageId: product,
    title: title,
    subtitle: subtitle,
    suggestBadge: 1,
    kpis: [
      { label: '花费', value: jztMoney(totalSpent), compare: jztMoney(totalSpent * 1.1), trend: 'up' },
      { label: 'GMV', value: jztMoney(totalGmv), compare: jztMoney(totalGmv * 0.9) },
      { label: 'ROI', value: roi.toFixed(2), compare: (roi * 0.95).toFixed(2) },
      { label: '推广计划', value: plans.length, compare: plans.length },
      { label: '成交订单', value: jztNum(plans.reduce((s,p)=>s+(p.orders||0),0)), compare: '-' },
      { label: '点击量', value: jztNum(plans.reduce((s,p)=>s+(p.click||0),0)), compare: '-' }
    ],
    createLabel: '+ 新建计划',
    createHandler: "createProductPlan('" + product + "')",
    showBudgetShare: false,
    plans: plans,
    rows: plans,
    columns: [
      { title: '推广计划', key: 'name', render: r => `<div class="plan-cell">${r.thumb}<div class="plan-info"><div class="plan-name">${r.name}</div><div class="plan-id">ID：${r.planId}</div></div></div>` },
      { title: '操作', key: 'op', render: r => jztOpGroup(r.id, {}) },
      { title: '状态', key: 'status', render: r => jztStatusSwitch(r.id, r.status) },
      { title: '预算', key: 'budget', render: r => jztMoney(r.budget || 0) },
      { title: '花费', key: 'spent', sort: true, render: r => jztMoney(r.spent || 0) },
      { title: 'GMV', key: 'gmv', render: r => jztMoney(r.gmv || 0) },
      { title: 'ROI', key: 'roi', render: r => (r.roi || 0).toFixed(2) },
      { title: '操作', key
      { title: '诊断建议', key: 'diagnosis', render: r => jztDiagnosis(r.diagnosis) }
    ],
    summary: { name: '汇总共' + plans.length + '条计划', spent: jztMoney(totalSpent), roi: roi.toFixed(2) }
  };
  renderJztToolPage(content, cfg);
}

// 缺失的辅助函数兜底
function showAutoRule(pageId) { toast('自动规则：为此页面添加自动化策略', 'info'); navigate('automation'); }
function showBudgetShare(pageId) { toast('预算共享组管理', 'info'); }
function copyPlan(planId) { toast('计划已复制', 'success'); }
function topPlan(planId) { toast('计划已置顶', 'success'); }
function showPlanLog(planId) { toast('查看操作日志', 'info'); }
function showSceneEffectReport(scene, title) { toast('效果报表：' + title, 'info'); }
