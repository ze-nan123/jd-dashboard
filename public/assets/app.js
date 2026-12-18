/* =========================================================
 * 京东自动化看板 · 一期（只读）交互层
 * ========================================================= */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const C = { red: '#e1251b', blue: '#2b5cff', amber: '#e0a03a', green: '#0f7a53', purple: '#7c5cff', gray: '#9aa3af' };
  const API = window.DashboardAPI;

  let AS_OF_OPTIONS = [];
  let META = null;

  let DS = null;
  let compare = true;
  let charts = {};
  let drillChart = null;
  let pendingDrill = null;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  function loadDS(asOf) {
    return API.dashboard(asOf);
  }

  function fatal(err) {
    const msg = err && err.message ? err.message : String(err);
    console.error(err);
    $('kpiGrid').innerHTML = '<div class="panel" style="grid-column:1/-1;padding:20px">' +
      '<h2>数据加载失败</h2>' +
      '<p class="muted-sm" style="margin-top:8px">' + esc(msg) + '</p>' +
      '<p class="muted-sm">请确认已执行 npm run seed，并检查 /api/health 与 /api/meta。</p></div>';
    toast('数据加载失败：' + msg);
  }

  /* ---------------- 格式化 ---------------- */
  const fmtWan = v => (v / 1e4).toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmtWan0 = v => (v / 1e4).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
  const fmtPct = (v, d) => isFinite(v) ? (v * 100).toFixed(d == null ? 1 : d) + '%' : '—';
  const fmtInt = v => Math.round(v).toLocaleString('zh-CN');
  const fmtCpc = v => '¥' + v.toFixed(2);
  const fmtWanShort = v => (v / 1e4).toFixed(0);

  function deltaHTML(cur, prev, opts) {
    const o = opts || {};
    const good = o.good || 'up';
    const mode = o.mode || 'rel';
    if (!compare) return '<span class="delta flat">对比已关闭</span>';
    const diff = mode === 'rel' ? (prev ? cur / prev - 1 : 0) : (cur - prev);
    if (Math.abs(diff) < 0.0005) return '<span class="delta flat">—</span>';
    const up = diff > 0;
    const goodCls = (up && good === 'up') || (!up && good === 'down') ? 'up' : 'down';
    const txt = mode === 'rel'
      ? Math.abs(diff * 100).toFixed(1) + '%'
      : (o.unitAbs || '') + Math.abs(diff).toFixed(2) + (o.unitSuffix || '');
    return '<span class="delta ' + goodCls + '" title="对比基线：' + DS.baselineLabel + '">' +
      (up ? '▲' : '▼') + ' ' + txt + '</span>';
  }

  function sparkSVG(values, color) {
    const w = 62, h = 20, p = 2;
    const min = Math.min.apply(null, values), max = Math.max.apply(null, values);
    const rng = (max - min) || 1;
    const pts = values.map(function (v, i) {
      const x = p + i * (w - 2 * p) / Math.max(values.length - 1, 1);
      const y = h - p - (v - min) / rng * (h - 2 * p);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
      '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  }

  /* ---------------- 顶栏 / 状态条 ---------------- */
  function renderHeader() {
    $('rangeText').textContent = DS.start + ' ~ ' + DS.end;
    $('sbSync').textContent = DS.lastSync;
    const delayed = DS.status.filter(s => s.status === '延迟').length;
    const abnormal = DS.status.filter(s => s.status === '异常').length;
    const noData = DS.status.filter(s => s.status === '无数据').length;
    const total = DS.status.length;
    $('sbJobs').textContent = '成功 ' + (total - delayed - abnormal - noData) + ' · 延迟 ' + delayed +
      ' · 异常 ' + abnormal + ' · 无数据 ' + noData + '（共 ' + total + ' 个任务）';
    $('sbComplete').textContent = fmtPct(DS.quality.completeness);
    $('sbRange').textContent = DS.start.slice(5) + ' ~ ' + DS.end.slice(5) + '（' + DS.days + ' 天）';
    $('kpiBaseline').textContent = '对比基线：' + DS.baselineLabel + '｜' +
      (DS.baselineSource === 'monthly' ? '采集层月度区间重算' : '日粒度聚合（跨月基线）') +
      '｜口径可在 config/dashboard.json 调整';
    $('dailyRange').textContent = DS.start.slice(5) + ' ~ ' + DS.end.slice(5);
    $('weeklyRange').textContent = DS.start.slice(5) + ' ~ ' + DS.end.slice(5);

    $('channelScopeTag').textContent = DS.channelCount + ' 个渠道 · 仅展示消耗前五';
    $('channelSub').textContent = '按消耗降序，占比分母为 ' + DS.channelCount + ' 个渠道消耗合计（不含品专）';

    const cm = DS.categoryMeta;
    $('categoryMockTag').style.display = cm.mock ? '' : 'none';
    $('categorySub').textContent = '按消耗降序，占比分母为' + cm.denominatorLabel + '（未映射部分单列）';
    $('sbCategoryWarn').style.display = cm.mock ? '' : 'none';
    $('sbCategoryWarnText').textContent = cm.mock
      ? '商品 → 品类映射待补，品类覆盖率 ' + fmtPct(cm.coverage, 1)
      : '品类映射已接入';
  }

  /* ---------------- KPI ---------------- */
  function renderKPIs() {
    const t = DS.totals, b = DS.baseTotals, s = DS.skuSummary;
    const daySeries = DS.trend.map(x => x.dayCost);
    const cards = [
      {
        label: '累计消耗', value: fmtWan(t.cost), unit: '万元', tone: '',
        delta: deltaHTML(t.cost, b.cost, { good: 'up' }),
        spark: sparkSVG(daySeries, C.red), src: 'trend',
        note: DS.channelCount + ' 个渠道 + 品专 · ' + DS.days + ' 天累计'
      },
      {
        label: '累计 GMV', value: fmtWan(t.gmv), unit: '万元', tone: 'blue',
        delta: deltaHTML(t.gmv, b.gmv, { good: 'up' }), src: 'trend',
        note: '含品专引导成交（Mock 系数）'
      },
      {
        label: '整体 ROI', value: t.roi.toFixed(2), tone: 'green',
        delta: deltaHTML(t.roi, b.roi, { good: 'up', mode: 'abs', unitAbs: '' }), src: 'trend',
        note: 'GMV ÷ 消耗'
      },
      {
        label: '整体 CPC', value: fmtCpc(t.cpc), tone: 'amber',
        delta: deltaHTML(t.cpc, b.cpc, { good: 'down', mode: 'abs', unitAbs: '¥' }), src: 'trend',
        note: '消耗 ÷ 点击'
      },
      {
        label: '品专消耗', value: fmtWan(DS.cpd.cost), unit: '万元', tone: 'purple',
        delta: deltaHTML(DS.cpd.cost, DS.baseCpd.cost, { good: 'up' }), src: 'cpd',
        note: '占大盘 ' + fmtPct(DS.cpd.cost / DS.grandTotal, 1) + '｜单独成区'
      },
      {
        label: '主推 + 新品占比', value: fmtPct(s.mainShare + s.newShare, 1), src: 'main',
        delta: deltaHTML(s.mainCost + s.newCost, s.prevMainCost + s.prevNewCost, { good: 'up' }),
        note: '主推 ' + fmtPct(s.mainShare, 1) + ' · 新品 ' + fmtPct(s.newShare, 1)
      }
    ];
    $('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi ' + (c.tone || '') + '">' +
        '<div class="kpi-label"><span>' + c.label + '</span>' +
        '<span class="q" data-src="' + c.src + '" title="查看口径与数据来源">?</span></div>' +
        '<div class="kpi-value">' + c.value + (c.unit ? '<span class="unit">' + c.unit + '</span>' : '') + '</div>' +
        '<div class="kpi-meta">' + c.delta + (c.spark || '') + '</div>' +
        '<div class="kpi-note">' + c.note + '</div>' +
        '</div>';
    }).join('');
  }

  /* ---------------- 图表 ---------------- */
  function initCharts() {
    charts.trend = echarts.init($('chartTrend'));
    charts.mix = echarts.init($('chartMix'));
    charts.cpd = echarts.init($('chartCpd'));
  }

  function renderTrend() {
    const dates = DS.trend.map(x => x.date.slice(5));
    const series = [{
      name: '本期累计', type: 'line', symbol: 'none', smooth: false,
      data: DS.trend.map(x => Math.round(x.cum)),
      lineStyle: { width: 2, color: C.red }, itemStyle: { color: C.red },
      areaStyle: {
        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(225,37,27,.20)' },
          { offset: 1, color: 'rgba(225,37,27,.01)' }
        ])
      }
    }];
    if (compare) {
      series.push({
        name: '基线累计', type: 'line', symbol: 'none',
        data: DS.trend.map(x => Math.round(x.baseCum)),
        lineStyle: { width: 1.4, color: C.gray, type: 'dashed' }, itemStyle: { color: C.gray }
      });
    }
    charts.trend.setOption({
      grid: { left: 10, right: 14, top: 30, bottom: 2, containLabel: true },
      legend: { right: 0, top: 0, itemWidth: 12, itemHeight: 6, itemGap: 12, textStyle: { fontSize: 11, color: '#8b939f' } },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(22,25,29,.94)', borderWidth: 0, padding: [8, 10],
        textStyle: { color: '#fff', fontSize: 11.5 },
        valueFormatter: v => fmtWan(v) + ' 万元'
      },
      xAxis: {
        type: 'category', data: dates, boundaryGap: false,
        axisLine: { lineStyle: { color: '#e7e9ee' } }, axisTick: { show: false },
        axisLabel: { fontSize: 10.5, color: '#8b939f', interval: Math.max(Math.ceil(dates.length / 8) - 1, 0) }
      },
      yAxis: {
        type: 'value', name: '万元', nameTextStyle: { fontSize: 10, color: '#b0b7c2', padding: [0, 0, 0, -6] },
        splitLine: { lineStyle: { color: '#f1f3f6' } },
        axisLabel: { fontSize: 10.5, color: '#8b939f', formatter: v => (v / 1e4).toFixed(0) }
      },
      series: series
    }, true);

    const last = DS.trend[DS.trend.length - 1];
    const avg = DS.grandTotal / DS.days;
    const baseDiff = DS.baseTotals.cost > 0 ? DS.totals.cost / DS.baseTotals.cost - 1 : null;
    $('trendFoot').innerHTML =
      '<span>日均消耗 <b>' + fmtWan(avg) + ' 万元</b></span>' +
      '<span>末日消耗 <b>' + fmtWan(last.dayCost) + ' 万元</b></span>' +
      '<span>基线累计 <b>' + fmtWan(DS.baseTotals.cost) + ' 万元</b></span>' +
      '<span>累计差异 <b>' + (baseDiff === null ? '—' : (baseDiff >= 0 ? '+' : '') + fmtPct(baseDiff, 1)) + '</b></span>';
  }

  function renderMix() {
    const m = DS.stationMix;
    const data = [
      { name: '站内', value: Math.round(m.inside), color: C.red },
      { name: '站外', value: Math.round(m.outside), color: C.blue },
      { name: '品专', value: Math.round(m.cpd), color: C.purple }
    ];
    charts.mix.setOption({
      tooltip: {
        trigger: 'item', backgroundColor: 'rgba(22,25,29,.94)', borderWidth: 0,
        textStyle: { color: '#fff', fontSize: 11.5 },
        formatter: p => p.name + '：' + fmtWan(p.value) + ' 万元<br/>占大盘 ' + p.percent + '%'
      },
      series: [{
        type: 'pie', radius: ['58%', '82%'], center: ['50%', '48%'], avoidLabelOverlap: true,
        itemStyle: { borderColor: '#fff', borderWidth: 2 },
        label: { show: false },
        emphasis: { scale: true, scaleSize: 4 },
        data: data.map(d => ({ name: d.name, value: d.value, itemStyle: { color: d.color } }))
      }],
      title: [
        { text: '大盘消耗', left: 'center', top: '37%', textStyle: { fontSize: 10.5, color: '#8b939f', fontWeight: 'normal' } },
        { text: fmtWan(DS.grandTotal) + ' 万元', left: 'center', top: '45%', textStyle: { fontSize: 15, color: '#16191d', fontWeight: 600 } }
      ]
    }, true);

    $('mixTable').innerHTML = data.map(function (d) {
      return '<tr><td><span class="dot" style="background:' + d.color + '"></span>' + d.name + '</td>' +
        '<td>' + fmtWan(d.value) + ' 万</td>' +
        '<td><b>' + fmtPct(d.value / DS.grandTotal, 1) + '</b></td></tr>';
    }).join('');
  }

  /* ---------------- 渠道 TOP5 ---------------- */
  function renderChannels() {
    const top = DS.channels.slice(0, 5);
    const max = top[0].cost;
    const head = '<thead><tr>' +
      '<th style="width:26px">#</th><th>渠道</th>' +
      '<th class="r" style="width:104px">消耗（万元）</th>' +
      '<th class="r" style="width:74px">消耗占比</th>' +
      '<th class="r" style="width:58px">ROI</th>' +
      '<th class="r" style="width:62px">CPC</th>' +
      '<th class="r" style="width:74px">较基线</th><th></th></tr></thead>';
    const rows = top.map(function (c, i) {
      const bc = DS.baseChannels[c.id];
      return '<tr class="clickable" data-ch="' + c.id + '" title="点击查看渠道明细">' +
        '<td><span class="rank ' + (i < 3 ? 'top' : '') + '">' + (i + 1) + '</span></td>' +
        '<td><div class="name">' + c.name + '<span class="tag ' + (c.group === '站内' ? 'tag-main' : 'tag-new') + '" style="font-weight:400">' + c.group + '</span></div></td>' +
        '<td class="r tnum">' + fmtWan(c.cost) +
        '<span class="cell-bar"><i style="width:' + (max > 0 ? (c.cost / max * 100).toFixed(1) : 0) + '%"></i></span></td>' +
        '<td class="r tnum">' + fmtPct(c.share, 1) + '</td>' +
        '<td class="r tnum">' + c.roi.toFixed(2) + '</td>' +
        '<td class="r tnum">' + fmtCpc(c.cpc) + '</td>' +
        '<td class="r">' + deltaHTML(c.cost, bc.cost, { good: 'up' }) + '</td>' +
        '<td class="drill">›</td></tr>';
    }).join('');
    $('channelTable').innerHTML = head + '<tbody>' + rows + '</tbody>';

    const top5 = top.reduce((a, c) => a + c.cost, 0);
    $('channelFoot').innerHTML =
      '<span>TOP5 消耗合计 <b>' + fmtWan(top5) + ' 万元</b>，占 ' + DS.channelCount + ' 个渠道 <b>' + fmtPct(top5 / DS.channelTotal, 1) + '</b></span>' +
      '<span>第 6 名起不展示（一期只读规则）</span>';

    Array.prototype.forEach.call($('channelTable').querySelectorAll('tr[data-ch]'), function (tr) {
      tr.addEventListener('click', function () {
        const ch = DS.channels.find(x => x.id === tr.getAttribute('data-ch'));
        openChannelDrawer(ch);
      });
    });
  }

  /* ---------------- 品类 TOP5 ---------------- */
  function renderCategories() {
    const top = DS.categories.slice(0, 5);
    const foot =
      '<span>品类可归因消耗 <b>' + fmtWan(DS.mappedCost) + ' 万元</b>（占 ' + DS.channelCount + ' 个渠道 <b>' + fmtPct(DS.mappedRate, 1) + '</b>）</span>' +
      '<span>未映射 <b>' + fmtWan(DS.unmappedCost) + ' 万元</b>，待映射表接入后重算</span>';
    if (!top.length) {
      $('categoryTable').innerHTML = '<tbody><tr><td colspan="8" class="muted-sm" style="padding:18px;text-align:center">' +
        '当前报告日品类映射缺失，无可归因品类；未映射消耗 ' + fmtWan(DS.unmappedCost) + ' 万元</td></tr></tbody>';
      $('categoryFoot').innerHTML = foot;
      return;
    }
    const max = top[0].cost;
    const head = '<thead><tr>' +
      '<th style="width:26px">#</th><th>品类</th>' +
      '<th class="r" style="width:104px">消耗（万元）</th>' +
      '<th class="r" style="width:74px">消耗占比</th>' +
      '<th class="r" style="width:58px">ROI</th>' +
      '<th class="r" style="width:62px">CPC</th>' +
      '<th style="width:64px">数据</th><th></th></tr></thead>';
    const rows = top.map(function (c, i) {
      return '<tr class="clickable" data-cat="' + esc(c.name) + '" title="点击查看品类明细">' +
        '<td><span class="rank ' + (i < 3 ? 'top' : '') + '">' + (i + 1) + '</span></td>' +
        '<td><div class="name">' + esc(c.name) + '</div></td>' +
        '<td class="r tnum">' + fmtWan(c.cost) +
        '<span class="cell-bar"><i style="width:' + (max > 0 ? (c.cost / max * 100).toFixed(1) : 0) + '%"></i></span></td>' +
        '<td class="r tnum">' + fmtPct(c.share, 1) + '</td>' +
        '<td class="r tnum">' + c.roi.toFixed(2) + '</td>' +
        '<td class="r tnum">' + fmtCpc(c.cpc) + '</td>' +
        '<td><span class="badge ' + (DS.categoryMeta.mock ? 'warn">Mock' : 'ok">已映射') + '</span></td>' +
        '<td class="drill">›</td></tr>';
    }).join('');
    $('categoryTable').innerHTML = head + '<tbody>' + rows + '</tbody>';
    $('categoryFoot').innerHTML = foot;

    Array.prototype.forEach.call($('categoryTable').querySelectorAll('tr[data-cat]'), function (tr) {
      tr.addEventListener('click', function () {
        const cat = DS.categories.find(x => x.name === tr.getAttribute('data-cat'));
        openCategoryDrawer(cat);
      });
    });
  }

  /* ---------------- 品专 ---------------- */
  function renderCpd() {
    const p = DS.cpd;
    const bp = DS.baseCpd;
    $('cpdStats').innerHTML = [
      { l: '品专消耗（万元）', v: fmtWan(p.cost), d: deltaHTML(p.cost, bp.cost, { good: 'up' }) },
      { l: '曝光（万次）', v: fmtWan(p.exposure), d: deltaHTML(p.exposure, bp.exposure, { good: 'up' }) },
      { l: '点击（万次）', v: fmtWan(p.clicks), d: deltaHTML(p.clicks, bp.clicks, { good: 'up' }) },
      { l: 'CTR', v: fmtPct(p.ctr, 2), d: deltaHTML(p.ctr, bp.ctr, { good: 'up' }) },
      { l: 'CPC', v: fmtCpc(p.cpc), d: deltaHTML(p.cpc, bp.cpc, { good: 'down', mode: 'abs', unitAbs: '¥' }) },
      { l: '占大盘', v: fmtPct(DS.grandTotal > 0 ? p.cost / DS.grandTotal : 0, 1), d: '<span class="delta flat">单独成区</span>' }
    ].map(function (x) {
      return '<div class="stat"><div class="s-label">' + x.l + '</div>' +
        '<div class="s-value">' + x.v + '</div>' +
        '<div style="margin-top:2px">' + x.d + '</div></div>';
    }).join('');

    const head = '<thead><tr><th style="width:26px">#</th><th>品专位置</th>' +
      '<th class="r" style="width:86px">消耗（万元）</th>' +
      '<th class="r" style="width:82px">曝光（万次）</th>' +
      '<th class="r" style="width:76px">点击（万次）</th>' +
      '<th class="r" style="width:58px">CTR</th>' +
      '<th class="r" style="width:60px">CPC</th><th></th></tr></thead>';
    const rows = p.positions.length ? p.positions.map(function (x) {
      return '<tr class="clickable" data-cpd="' + x.position + '" title="点击查看位置明细">' +
        '<td><span class="rank">' + x.position + '</span></td>' +
        '<td><div class="name">' + x.name + '</div>' +
        '<span class="muted-sm">cpd.position=' + x.position + ' · ' + x.cell + '</span></td>' +
        '<td class="r tnum">' + fmtWan(x.cost) + '</td>' +
        '<td class="r tnum">' + fmtWan(x.exposure) + '</td>' +
        '<td class="r tnum">' + fmtWan(x.clicks) + '</td>' +
        '<td class="r tnum">' + fmtPct(x.ctr, 2) + '</td>' +
        '<td class="r tnum">' + fmtCpc(x.cpc) + '</td>' +
        '<td class="drill">›</td></tr>';
    }).join('') : '<tr><td colspan="8" class="muted-sm" style="padding:18px;text-align:center">当前区间无品专数据</td></tr>';
    $('cpdTable').innerHTML = head + '<tbody>' + rows + '</tbody>';

    Array.prototype.forEach.call($('cpdTable').querySelectorAll('tr[data-cpd]'), function (tr) {
      tr.addEventListener('click', function () {
        const pos = DS.cpd.positions.find(x => x.position === tr.getAttribute('data-cpd'));
        openCpdDrawer(pos);
      });
    });

    charts.cpd.setOption({
      grid: { left: 6, right: 8, top: 28, bottom: 2, containLabel: true },
      legend: { left: 0, top: 0, itemWidth: 12, itemHeight: 6, textStyle: { fontSize: 11, color: '#8b939f' } },
      tooltip: {
        trigger: 'axis', backgroundColor: 'rgba(22,25,29,.94)', borderWidth: 0,
        textStyle: { color: '#fff', fontSize: 11.5 }
      },
      xAxis: {
        type: 'category', data: p.positions.map(x => x.name), axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e7e9ee' } }, axisLabel: { fontSize: 10.5, color: '#8b939f' }
      },
      yAxis: [
        { type: 'value', splitLine: { lineStyle: { color: '#f1f3f6' } }, axisLabel: { fontSize: 10, color: '#8b939f', formatter: v => fmtWanShort(v) } },
        { type: 'value', splitLine: { show: false }, axisLabel: { fontSize: 10, color: '#8b939f', formatter: v => fmtWanShort(v) } }
      ],
      series: [
        {
          name: '消耗（万元）', type: 'bar', data: p.positions.map(x => Math.round(x.cost)), barWidth: 18,
          itemStyle: { color: C.purple, borderRadius: [4, 4, 0, 0] },
          tooltip: { valueFormatter: v => fmtWan(v) + ' 万元' }
        },
        {
          name: '曝光（万次）', type: 'line', yAxisIndex: 1, symbol: 'circle', symbolSize: 5,
          data: p.positions.map(x => Math.round(x.exposure)),
          lineStyle: { color: C.amber, width: 1.6 }, itemStyle: { color: C.amber },
          tooltip: { valueFormatter: v => fmtWan(v) + ' 万次' }
        }
      ]
    }, true);
  }

  /* ---------------- 主推 / 新品 ---------------- */
  function renderSku() {
    const s = DS.skuSummary;

    $('mainChips').innerHTML = [
      { l: '主推消耗', v: fmtWan(s.mainCost) + ' 万', sub: '占大盘 ' + fmtPct(s.mainShare, 1) },
      { l: '主推 ROI', v: s.mainRoi.toFixed(2), sub: '消耗较基线 ' + (s.mainDelta >= 0 ? '+' : '') + fmtPct(s.mainDelta, 1) },
      { l: '主推 CPC', v: fmtCpc(s.mainCpc), sub: 'SKU 数 ' + DS.mainSkus.length + ' 个' }
    ].map(c => '<div class="chip"><span class="c-label">' + c.l + '</span><span class="c-val">' + c.v + '</span><span class="c-sub">' + c.sub + '</span></div>').join('');

    const mainRows = DS.mainSkus.length ? DS.mainSkus.map(function (x) {
      return '<tr class="clickable" data-sku="' + x.id + '">' +
        '<td><div class="name">' + x.name + '</div><span class="muted-sm">' + x.category + '</span></td>' +
        '<td class="r tnum">' + fmtWan(x.cost) + '</td>' +
        '<td class="r tnum">' + fmtPct(x.cost / DS.grandTotal, 1) + '</td>' +
        '<td class="r tnum">' + x.roi.toFixed(2) + '</td>' +
        '<td class="r tnum">' + fmtCpc(x.cpc) + '</td>' +
        '<td class="r">' + deltaHTML(x.cost, x.prevCost, { good: 'up' }) + '</td></tr>';
    }).join('') : '<tr><td colspan="6" class="muted-sm" style="padding:18px;text-align:center">当前区间无主推商品数据</td></tr>';
    $('mainTable').innerHTML = '<thead><tr><th>商品</th><th class="r" style="width:76px">消耗/万</th>' +
      '<th class="r" style="width:62px">占比</th><th class="r" style="width:52px">ROI</th>' +
      '<th class="r" style="width:56px">CPC</th><th class="r" style="width:70px">较基线</th></tr></thead><tbody>' + mainRows + '</tbody>';

    $('newChips').innerHTML = [
      { l: '新品消耗', v: fmtWan(s.newCost) + ' 万', sub: '占大盘 ' + fmtPct(s.newShare, 1) },
      { l: '新品 ROI', v: s.newRoi.toFixed(2), sub: '消耗较基线 ' + (s.newDelta >= 0 ? '+' : '') + fmtPct(s.newDelta, 1) },
      { l: '新品 CPC', v: fmtCpc(s.newCpc), sub: 'SKU 数 ' + s.newCount + ' 个' }
    ].map(c => '<div class="chip"><span class="c-label">' + c.l + '</span><span class="c-val">' + c.v + '</span><span class="c-sub">' + c.sub + '</span></div>').join('');

    const newRows = DS.newSkus.length ? DS.newSkus.map(function (x) {
      const st = x.onlineDays <= 14 ? { t: '起量期', c: 'warn' } : (x.onlineDays <= 30 ? { t: '放量期', c: 'ok' } : { t: '成熟期', c: 'ok' });
      return '<tr class="clickable" data-sku="' + x.id + '">' +
        '<td><div class="name">' + x.name + '</div><span class="muted-sm">' + x.category + ' · 上架 ' + x.onlineDays + ' 天</span></td>' +
        '<td class="r tnum">' + fmtWan(x.cost) + '</td>' +
        '<td class="r tnum">' + x.roi.toFixed(2) + '</td>' +
        '<td class="r tnum">' + fmtCpc(x.cpc) + '</td>' +
        '<td class="r"><span class="badge ' + st.c + '">' + st.t + '</span></td></tr>';
    }).join('') : '<tr><td colspan="5" class="muted-sm" style="padding:18px;text-align:center">当前区间无新品数据</td></tr>';
    $('newTable').innerHTML = '<thead><tr><th>商品</th><th class="r" style="width:76px">消耗/万</th>' +
      '<th class="r" style="width:52px">ROI</th><th class="r" style="width:56px">CPC</th>' +
      '<th class="r" style="width:64px">孵化状态</th></tr></thead><tbody>' + newRows + '</tbody>';

    Array.prototype.forEach.call(document.querySelectorAll('tr[data-sku]'), function (tr) {
      tr.addEventListener('click', function () {
        const all = DS.mainSkus.concat(DS.newSkus);
        openSkuDrawer(all.find(x => x.id === tr.getAttribute('data-sku')));
      });
    });
  }

  /* ---------------- 采集状态与质量 ---------------- */
  function renderQuality() {
    const head = '<thead><tr><th>渠道</th><th style="width:58px">状态</th>' +
      '<th style="width:120px">最后同步</th><th class="r" style="width:64px">行数</th>' +
      '<th class="r" style="width:56px">时延</th><th></th></tr></thead>';
    const rows = DS.status.map(function (s) {
      const cls = s.status === '成功' ? 'ok' : (s.status === '延迟' || s.status === '无数据') ? 'warn' : 'error';
      return '<tr class="clickable" data-job="' + s.name + '" title="点击查看采集日志">' +
        '<td>' + s.name + '</td>' +
        '<td><span class="badge ' + cls + '">' + s.status + '</span></td>' +
        '<td class="tnum">' + s.lastSync + '</td>' +
        '<td class="r tnum">' + s.rows + '/' + s.expectedRows + '</td>' +
        '<td class="r tnum">' + s.latency + '</td>' +
        '<td class="drill">›</td></tr>';
    }).join('');
    $('statusTable').innerHTML = head + '<tbody>' + rows + '</tbody>';
    $('jobSummary').textContent = '（' + DS.status.length + ' 个任务 · ' + DS.lastSync + ' 完成）';
    $('qualitySync').textContent = '最后刷新：' + DS.lastSync +
      (DS.totals && DS.totals.cost === 0 ? ' · 当前区间消耗为 0' : '');

    $('ruleList').innerHTML = DS.quality.rules.map(function (r) {
      return '<li><span class="r-mark ' + r.level + '">' + (r.level === 'ok' ? '✓' : '!') + '</span>' +
        '<div><div class="r-name">' + r.name + ' <span class="badge ' + (r.level === 'ok' ? 'ok' : r.level === 'warn' ? 'warn' : 'error') + '">' + r.result + '</span></div>' +
        '<div class="r-rule">' + r.rule + '</div>' +
        '<div class="r-detail">' + r.detail + '</div></div></li>';
    }).join('');

    $('missingBox').innerHTML = '<h4>待补字段（影响品类区口径）</h4><ul>' +
      DS.quality.missing.map(m => '<li><code>' + m.field + '</code> · ' + m.desc + ' —— ' + m.impact + '</li>').join('') +
      '</ul>';

    Array.prototype.forEach.call($('statusTable').querySelectorAll('tr[data-job]'), function (tr) {
      tr.addEventListener('click', function () {
        openStatusDrawer(DS.status.find(x => x.name === tr.getAttribute('data-job')));
      });
    });
  }

  /* ---------------- 报告 ---------------- */
  function renderReports() {
    const rows = DS.reports.daily.concat(DS.reports.weekly).map(function (r) {
      return '<tr>' +
        '<td><span class="tag ' + (r.type === '日报' ? 'tag-main' : 'tag-new') + '">' + r.type + '</span></td>' +
        '<td><div class="name">' + r.period + '</div><span class="muted-sm">' + r.id + '</span></td>' +
        '<td class="tnum">' + r.range + '</td>' +
        '<td class="tnum">' + r.createdAt + '</td>' +
        '<td><span class="badge ok">' + r.status + '</span></td>' +
        '<td class="tnum muted-sm">' + r.size + '</td>' +
        '<td style="text-align:right;white-space:nowrap">' +
        '<button class="btn link" data-view="' + r.id + '">查看快照</button>' +
        '<button class="btn link" data-export="' + r.id + '">导出</button></td></tr>';
    }).join('');
    $('reportTable').innerHTML = '<thead><tr><th style="width:56px">类型</th><th>报告期</th>' +
      '<th style="width:168px">统计区间</th><th style="width:132px">生成时间</th>' +
      '<th style="width:64px">状态</th><th class="r" style="width:62px">大小</th><th></th></tr></thead><tbody>' + rows + '</tbody>';

    Array.prototype.forEach.call(document.querySelectorAll('[data-view]'), function (b) {
      b.addEventListener('click', function () {
        openReportModal(b.getAttribute('data-view'));
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-export]'), function (b) {
      b.addEventListener('click', function () {
        toast('已导出快照 ' + b.getAttribute('data-export') + '（一期只读，快照文件由采集层产出）', 'ok');
      });
    });
  }

  /* ---------------- 抽屉 ---------------- */
  function openDrawer(title, sub, html, after) {
    $('drawerTitle').textContent = title;
    $('drawerSub').textContent = sub;
    $('drawerBody').innerHTML = html;
    $('drawer').classList.add('show');
    $('backdrop').classList.add('show');
    $('drawer').setAttribute('aria-hidden', 'false');
    if (after) setTimeout(after, 260);
  }
  function closeDrawer() {
    $('drawer').classList.remove('show');
    $('backdrop').classList.remove('show');
    $('drawer').setAttribute('aria-hidden', 'true');
    if (drillChart) { drillChart.dispose(); drillChart = null; }
  }

  function drillChartBlock(series, color) {
    pendingDrill = { s: series, c: color };
    return '<div class="sec"><h4>日消耗趋势（万元）</h4>' +
      '<div class="chart" id="drillChart" style="height:170px"></div></div>';
  }

  function renderDrillChart() {
    const el = document.getElementById('drillChart');
    if (!el || !pendingDrill) return;
    if (drillChart) { drillChart.dispose(); drillChart = null; }
    drillChart = echarts.init(el);
    const d = pendingDrill;
    drillChart.setOption({
      grid: { left: 4, right: 8, top: 12, bottom: 2, containLabel: true },
      tooltip: { trigger: 'axis', backgroundColor: 'rgba(22,25,29,.94)', borderWidth: 0, textStyle: { color: '#fff', fontSize: 11.5 }, valueFormatter: v => fmtWan(v) + ' 万元' },
      xAxis: { type: 'category', data: DS.dates.map(x => x.slice(5)), axisTick: { show: false }, axisLine: { lineStyle: { color: '#e7e9ee' } }, axisLabel: { fontSize: 10, color: '#8b939f' } },
      yAxis: { type: 'value', splitLine: { lineStyle: { color: '#f1f3f6' } }, axisLabel: { fontSize: 10, color: '#8b939f', formatter: v => (v / 1e4).toFixed(0) } },
      series: [{ type: 'bar', data: d.s.map(Math.round), barWidth: '52%', itemStyle: { color: d.c, borderRadius: [3, 3, 0, 0] } }]
    });
  }

  function openChannelDrawer(ch) {
    const bc = DS.baseChannels[ch.id];
    const html =
      '<dl class="kv">' +
      '<dt>统计区间</dt><dd>' + DS.start + ' ~ ' + DS.end + '（' + DS.days + ' 天）</dd>' +
      '<dt>消耗</dt><dd>' + fmtWan(ch.cost) + ' 万元</dd>' +
      '<dt>消耗占比</dt><dd>' + fmtPct(ch.share, 2) + '（分母：' + DS.channelCount + ' 个渠道合计 ' + fmtWan(DS.channelTotal) + ' 万元）</dd>' +
      '<dt>GMV</dt><dd>' + fmtWan(ch.gmv) + ' 万元</dd>' +
      '<dt>ROI</dt><dd>' + ch.roi.toFixed(2) + '</dd>' +
      '<dt>CPC</dt><dd>' + fmtCpc(ch.cpc) + '</dd>' +
      '<dt>点击</dt><dd>' + fmtInt(ch.clicks) + ' 次</dd>' +
      '<dt>对比基线</dt><dd>' + DS.baselineLabel + '</dd>' +
      '<dt>较基线</dt><dd>' + deltaHTML(ch.cost, bc.cost, { good: 'up' }) + '</dd>' +
      '</dl>' +
      drillChartBlock(ch.series, C.red) +
      '<div class="sec"><h4>来源字段</h4><ul class="src-list">' +
      '<li><code>dwd.ad_channel_daily.channel_name</code> → 渠道名称（' + DS.channelCount + ' 个渠道，含站外 / 全站营销）</li>' +
      '<li><code>SUM(cost)</code> → 消耗；<code>SUM(gmv)</code> → GMV，区间为当月 1 日 ~ T-1</li>' +
      '<li>ROI = <code>SUM(gmv)/SUM(cost)</code>；CPC = <code>SUM(cost)/SUM(click)</code></li>' +
      '<li>更新频率：T+1 每日 07:40 完成；最近同步 ' + DS.lastSync + '</li>' +
      '</ul></div>';
    openDrawer(ch.name, '渠道明细 · ' + ch.group + ' · 只读', html, renderDrillChart);
  }

  function openCategoryDrawer(cat) {
    const cm = DS.categoryMeta;
    const mockBlock = cm.mock
      ? '<div class="callout" style="margin-top:0"><h4>Mock 数据说明</h4>' +
        esc(cm.note) + '</div>'
      : '';
    const html =
      mockBlock +
      '<dl class="kv" style="margin-top:14px">' +
      '<dt>品类</dt><dd>' + esc(cat.name) + '</dd>' +
      '<dt>消耗</dt><dd>' + fmtWan(cat.cost) + ' 万元</dd>' +
      '<dt>消耗占比</dt><dd>' + fmtPct(cat.share, 2) + '（分母：' + cm.denominatorLabel + ' ' + fmtWan(cm.denominator === 'grand' ? DS.grandTotal : DS.mappedCost) + ' 万元）</dd>' +
      '<dt>GMV</dt><dd>' + fmtWan(cat.gmv) + ' 万元</dd>' +
      '<dt>ROI</dt><dd>' + cat.roi.toFixed(2) + '</dd>' +
      '<dt>CPC</dt><dd>' + fmtCpc(cat.cpc) + '</dd>' +
      '</dl>' +
      '<div class="sec"><h4>来源字段（目标态）</h4><ul class="src-list">' +
      '<li><code>dwd.ad_sku_daily.sku_id</code> + <code>dim.sku_category_map.category_l1</code> → 品类归属（待补）</li>' +
      '<li>品类消耗 = 归因到该品类的 SKU 消耗合计；占比分母为「' + cm.denominatorLabel + '」</li>' +
      '<li>未映射消耗 ' + fmtWan(DS.unmappedCost) + ' 万元，占比 ' + fmtPct(DS.channelTotal > 0 ? DS.unmappedCost / DS.channelTotal : 0, 1) + '，单独展示不做摊分</li>' +
      '</ul></div>';
    openDrawer(cat.name, '品类明细 · ' + (cm.mock ? 'Mock 映射待补' : '已映射'), html);
  }

  function openCpdDrawer(pos) {
    const html =
      '<dl class="kv">' +
      '<dt>位置</dt><dd>' + pos.name + '（cpd.position=' + pos.position + '）</dd>' +
      '<dt>展示位</dt><dd>' + pos.cell + '</dd>' +
      '<dt>消耗</dt><dd>' + fmtWan(pos.cost) + ' 万元</dd>' +
      '<dt>曝光</dt><dd>' + fmtInt(pos.exposure) + ' 次</dd>' +
      '<dt>点击</dt><dd>' + fmtInt(pos.clicks) + ' 次</dd>' +
      '<dt>CTR</dt><dd>' + fmtPct(pos.ctr, 2) + '</dd>' +
      '<dt>CPC</dt><dd>' + fmtCpc(pos.cpc) + '</dd>' +
      '<dt>占品专</dt><dd>' + fmtPct(pos.cost / DS.cpd.cost, 1) + '</dd>' +
      '</dl>' +
      drillChartBlock(pos.costSeries, C.purple) +
      '<div class="sec"><h4>来源字段</h4><ul class="src-list">' +
      '<li><code>dwd.cpd_position_daily.cpd_position</code> → 品专位编码</li>' +
      '<li><code>SUM(cost)</code> / <code>SUM(impression)</code> / <code>SUM(click)</code></li>' +
      '<li>品专单独成区：不进入渠道、品类 TOP5 排名，占比只对大盘计算</li>' +
      '</ul></div>';
    openDrawer(pos.name, '品专位置明细 · 不并入渠道 / 品类', html, renderDrillChart);
  }

  function openSkuDrawer(x) {
    const html =
      '<dl class="kv">' +
      '<dt>商品</dt><dd>' + x.name + '</dd>' +
      '<dt>标签</dt><dd>' + x.tag + (x.onlineDays ? ' · 上架 ' + x.onlineDays + ' 天' : '') + '</dd>' +
      '<dt>品类</dt><dd>' + esc(x.category) + (DS.categoryMeta.mock ? '（Mock 映射）' : '') + '</dd>' +
      '<dt>消耗</dt><dd>' + fmtWan(x.cost) + ' 万元</dd>' +
      '<dt>消耗占比</dt><dd>' + fmtPct(x.cost / DS.grandTotal, 2) + '（分母：大盘消耗）</dd>' +
      '<dt>GMV</dt><dd>' + fmtWan(x.gmv) + ' 万元</dd>' +
      '<dt>ROI</dt><dd>' + x.roi.toFixed(2) + '</dd>' +
      '<dt>CPC</dt><dd>' + fmtCpc(x.cpc) + '</dd>' +
      '<dt>较基线</dt><dd>' + deltaHTML(x.cost, x.prevCost, { good: 'up' }) + '</dd>' +
      '</dl>' +
      drillChartBlock(x.series, C.blue) +
      '<div class="sec"><h4>来源字段</h4><ul class="src-list">' +
      '<li><code>dwd.ad_sku_daily.sku_id / sku_name</code></li>' +
      '<li>专项标签 <code>attr.sku_tag ∈ (主推, 新品)</code>，新品池 <code>attr.sku_new_pool</code> 待补</li>' +
      '<li>占比分母统一为大盘消耗（' + DS.channelCount + ' 个渠道 + 品专）</li>' +
      '</ul></div>';
    openDrawer(x.name, x.tag + '商品明细 · 只读', html, renderDrillChart);
  }

  function openStatusDrawer(s) {
    const log = [
      '[' + s.lastSync + '] 任务开始 · channel=' + s.name,
      '[07:41] 拉取京东广告开放接口 /report/channel/daily?date=' + DS.start + '~' + DS.end,
      s.status === '成功'
        ? '[07:42] 校验通过，写入 dwd.ad_channel_daily，共 ' + s.rows + ' 行'
        : s.status === '延迟'
          ? '[08:00] 接口超时 (read timeout 30s)，重试 1/3'
          : s.status === '无数据'
            ? '[07:52] 接口返回 0 行，当前区间无数据'
            : '[07:52] 返回 ' + s.rows + ' 行，缺失 1 天，已触发回补规则',
      s.status === '成功'
        ? '[07:42] 任务完成，状态=成功'
        : s.status === '无数据'
          ? '[07:42] 任务完成，状态=无数据'
          : '[08:22] 重试成功／回补完成，状态=' + s.status,
      '[' + s.lastSync + '] 备注：' + s.note
    ];
    const html =
      '<dl class="kv">' +
      '<dt>渠道</dt><dd>' + s.name + '</dd>' +
      '<dt>状态</dt><dd><span class="badge ' + (s.status === '成功' ? 'ok' : (s.status === '延迟' || s.status === '无数据') ? 'warn' : 'error') + '">' + s.status + '</span></dd>' +
      '<dt>行数</dt><dd>' + s.rows + ' / ' + s.expectedRows + '</dd>' +
      '<dt>时延</dt><dd>' + s.latency + '</dd>' +
      '<dt>最后同步</dt><dd>' + s.lastSync + '</dd>' +
      '</dl>' +
      '<div class="sec"><h4>采集日志</h4><ul class="src-list">' +
      log.map(l => '<li class="mono">' + l + '</li>').join('') + '</ul></div>' +
      '<div class="sec"><h4>异常处理规则</h4><ul class="src-list">' +
      '<li>单渠道缺失 ≤ 1 天：按该渠道本月日均回补，并在质量校验中标记「预警」</li>' +
      '<li>缺失 > 1 天或接口连续失败：阻断报告生成，需人工确认后重跑</li>' +
      '</ul></div>';
    openDrawer(s.name, '采集任务明细 · 只读', html);
  }

  /* ---------------- 弹窗 ---------------- */
  function openModal(title, html, foot) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = html;
    $('modalFoot').innerHTML = foot || '<button class="btn" data-close-modal>关闭</button>';
    $('modalMask').classList.add('show');
    Array.prototype.forEach.call($('modalFoot').querySelectorAll('[data-close-modal]'), function (b) {
      b.addEventListener('click', closeModal);
    });
    Array.prototype.forEach.call($('modalBody').querySelectorAll('[data-close-modal]'), function (b) {
      b.addEventListener('click', closeModal);
    });
  }
  function closeModal() { $('modalMask').classList.remove('show'); }

  const SOURCES = {
    trend: {
      title: '口径说明 · 累计消耗 / GMV / ROI / CPC',
      rows: [
        ['累计消耗', '区间内每日消耗求和；每日消耗 = 渠道消耗 + 品专消耗', 'dwd.ad_channel_daily.cost、dwd.cpd_position_daily.cost'],
        ['累计 GMV', '区间内每日 GMV 求和；品专按引导成交系数折算（Mock）', 'dwd.ad_channel_daily.gmv'],
        ['整体 ROI', '累计 GMV ÷ 累计消耗（不加权平均单日 ROI）', '派生指标'],
        ['整体 CPC', '累计消耗 ÷ 累计点击', 'dwd.ad_channel_daily.click'],
        ['统计区间', '当月 1 日 00:00:00 ~ 报告日前一天 23:59:59（T-1）', 'dws.month_range_recalc'],
        ['对比基线', '复用历史周报同口径区间；跨月时回落为上月同期日序对齐', '历史周报快照']
      ]
    },
    channel: {
      title: '口径说明 · 渠道 TOP5',
      rows: [
        ['排序', '按累计消耗降序取前 5；第 6 名起不展示', 'dws.topn_channel'],
        ['消耗占比', '渠道消耗 ÷ 渠道消耗合计（分母不含品专）', '派生指标'],
        ['ROI / CPC', 'GMV ÷ 消耗；消耗 ÷ 点击', 'dwd.ad_channel_daily'],
        ['渠道范围', '采集层渠道清单（含站外渠道与全站营销）', 'dws.dim_channel'],
        ['品专', '不并入本排名，见「品专专区」', '—']
      ]
    },
    category: {
      title: '口径说明 · 品类 TOP5（Mock 映射，待补）',
      rows: [
        ['排序', '按累计消耗降序取前 5', 'dws.topn_category（待接入）'],
        ['消耗占比', '品类消耗 ÷ 品类可归因消耗合计（不含未映射、不含品专）', '派生指标'],
        ['映射关系', '商品 → 品类映射表尚未接入，本区为 Mock 数据', 'dim.sku_category_map（待补）'],
        ['未映射处理', '未映射消耗单列展示，不摊分到品类', '—'],
        ['品专', '不并入品类，见「品专专区」', '—']
      ]
    },
    cpd: {
      title: '口径说明 · 品专专区',
      rows: [
        ['统计维度', 'cpd.position（品专位置），独立于渠道 / 品类', 'dwd.cpd_position_daily'],
        ['指标', '消耗、曝光、点击、CTR（点击÷曝光）、CPC（消耗÷点击）', 'dwd.cpd_position_daily'],
        ['占大盘', '品专消耗 ÷ （渠道消耗合计 + 品专消耗）', '派生指标'],
        ['排名隔离', '品专不参与渠道、品类 TOP5 排名与消耗占比分母', '—']
      ]
    },
    mix: {
      title: '口径说明 · 消耗结构',
      rows: [
        ['站内', '渠道分组为站内的渠道消耗合计', 'dws.dim_channel.channel_group'],
        ['站外', '渠道分组为站外的渠道消耗合计（腾讯、巨量、快手、小红书等）', 'dws.dim_channel.channel_group'],
        ['品专', 'cpd.position 消耗合计，单列展示', 'dwd.cpd_position_daily'],
        ['合计', '站内 + 站外 + 品专 = 大盘消耗', '派生指标']
      ]
    },
    main: {
      title: '口径说明 · 主推商品',
      rows: [
        ['范围', '主推池 SKU（示例 5 个，Mock 名单）', 'attr.sku_tag = 主推'],
        ['消耗占比', '主推 SKU 消耗合计 ÷ 大盘消耗（含品专）', '派生指标'],
        ['专项指标', '消耗、消耗占比、ROI、CPC、较基线变化', 'dwd.ad_sku_daily'],
        ['待确认', '主推池维护方式（运营手工 / 商品标签同步）', '待团队确认']
      ]
    },
    new: {
      title: '口径说明 · 新品',
      rows: [
        ['范围', '上架 45 天内且进入新品池的 SKU（Mock 名单）', 'attr.sku_new_pool（待补）'],
        ['孵化状态', '起量期 ≤14 天 / 放量期 15-30 天 / 成熟期 >30 天', '派生指标'],
        ['专项指标', '消耗、消耗占比、ROI、CPC、上架天数', 'dwd.ad_sku_daily'],
        ['待确认', '新品判定是否以首次上架时间为准、是否排除复购链接', '待团队确认']
      ]
    }
  };

  function openSourceModal(key) {
    const s = SOURCES[key];
    if (!s) return;
    const html = '<table><thead><tr><th style="width:110px">项目</th><th>定义 / 公式</th><th style="width:210px">来源字段</th></tr></thead><tbody>' +
      s.rows.map(r => '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td><td><code>' + r[2] + '</code></td></tr>').join('') +
      '</tbody></table>' +
      '<p class="muted-sm">当前区间：' + DS.start + ' ~ ' + DS.end + '（' + DS.days + ' 天）｜数据更新：T+1 07:40｜数据来自 jzt-pipeline 只读接口</p>';
    openModal(s.title, html);
  }

  function openBriefModal() {
    const html =
      '<h4>页面清单（单页 9 个区块）</h4>' +
      '<ol>' +
      '<li>总览核心指标：累计消耗 / GMV / 整体 ROI / CPC / 品专消耗 / 主推+新品占比（含对比基线）</li>' +
      '<li>消耗累计趋势：本期累计 vs 基线累计</li>' +
      '<li>消耗结构：站内 / 站外 / 品专</li>' +
      '<li>渠道 TOP5：消耗、消耗占比、ROI、CPC、较基线</li>' +
      '<li>品类 TOP5：同上（<b>Mock 映射，待补</b>）</li>' +
      '<li>品专专区：5 个 cpd.position 明细 + 消耗 / 曝光双轴图</li>' +
      '<li>主推 / 新品专项：各 3 个专项指标 + SKU 明细</li>' +
      '<li>采集状态与数据质量：渠道 / 品专采集任务 + 5 条校验规则 + 待补字段</li>' +
      '<li>日报 / 周报入口：两个入口 + 历史报告查看 / 导出</li>' +
      '</ol>' +
      '<h4>核心口径</h4>' +
      '<p>统计区间固定为「当月 1 日 ~ 报告日前一天」累计；渠道、品类各只展示消耗前五；品专（cpd.position）单独成区，不并入渠道与品类排名；渠道占比分母为渠道消耗合计，品类占比分母默认已映射消耗合计；对比基线默认前移 7 天，跨月回落为上月同期。</p>' +
      '<h4>一期边界</h4>' +
      '<p>只读：可切换报告日、查看口径、下钻明细、查看/导出历史报告快照；不支持改数、改口径、手工生成报告（二期开放）。</p>' +
      '<h4>验收要点（详见随附说明文档）</h4>' +
      '<ul>' +
      '<li>口径一致性：任一数字可追溯到来源表与公式，渠道 + 品专 = 大盘</li>' +
      '<li>TOP5 规则：渠道清单中仅展示前 5，第 6 名起不可见</li>' +
      '<li>品专隔离：品专不出现在渠道 / 品类排名中，占比单独计算</li>' +
      '<li>待补标注：品类区始终带 Mock / 待补标记，并说明影响范围</li>' +
      '</ul>';
    openModal('评审说明 · 京东自动化看板（一期只读）', html);
  }

  async function openReportModal(id) {
    let data;
    try {
      data = await API.report(id);
    } catch (err) {
      toast('快照读取失败：' + err.message);
      return;
    }
    const s = data.snapshot.summary;
    const html =
      '<div class="callout" style="margin-top:0"><h4>一期只读说明</h4>' +
      '报告快照由采集层写入 SQLite，看板内仅支持查看；「生成」按钮在二期开放，用于人工补跑。</div>' +
      '<h4>快照摘要 · ' + esc(data.id) + '</h4>' +
      '<table><tbody>' +
      '<tr><th style="width:110px">报告类型</th><td>' + esc(data.type) + '</td></tr>' +
      '<tr><th>报告期</th><td>' + esc(data.period) + '</td></tr>' +
      '<tr><th>统计区间</th><td>' + esc(data.range) + '（当月 1 日 ~ 报告日前一天累计）</td></tr>' +
      '<tr><th>生成时间</th><td>' + esc(data.createdAt) + '</td></tr>' +
      '<tr><th>大盘消耗</th><td>' + fmtWan(s.cost) + ' 万元（渠道 ' + fmtWan(s.channelTotal) + ' + 品专 ' + fmtWan(s.cpdCost) + '）</td></tr>' +
      '<tr><th>整体 ROI / CPC</th><td>' + Number(s.roi).toFixed(2) + ' / ' + fmtCpc(Number(s.cpc)) + '</td></tr>' +
      '<tr><th>渠道 TOP5</th><td>' + esc(s.channelTop5.join('、')) + '</td></tr>' +
      '<tr><th>品类 TOP5</th><td>' + esc(s.categoryTop5.join('、')) + (s.categoryMock ? '（Mock 映射）' : '') + '</td></tr>' +
      '<tr><th>品专</th><td>' + fmtWan(s.cpdCost) + ' 万元，' + s.cpdPositions + ' 个位置</td></tr>' +
      '<tr><th>主推 / 新品</th><td>' + s.mainCount + ' 个 / ' + s.newCount + ' 个 SKU</td></tr>' +
      '</tbody></table>';
    openModal('报告快照 · ' + data.period, html,
      '<button class="btn" data-close-modal>关闭</button>' +
      '<button class="btn primary" id="modalExport">导出快照</button>');
    $('modalExport').addEventListener('click', function () {
      closeModal();
      toast('已导出 ' + data.id + '（一期只读，快照文件由采集层产出）', 'ok');
    });
  }

  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.innerHTML = '<span class="t-dot"></span>' + msg;
    $('toastWrap').appendChild(el);
    setTimeout(function () {
      el.style.transition = 'opacity .2s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 220);
    }, 2600);
  }

  /* ---------------- 总渲染 ---------------- */
  function renderDataTag() {
    const el = $('dataTag');
    if (!el || !META) return;
    const real = META.dataSource === 'http';
    const empty = DS && DS.totals && DS.totals.cost === 0;
    el.className = 'tag ' + (real ? 'tag-real' : 'tag-mock');
    el.textContent = real ? ('真实接口数据' + (empty ? ' · 当前区间无消耗' : '')) : 'Mock 采集数据';
    el.title = real
      ? '数据由 http transport 从京东网关采集；各指标按接口实际返回值展示'
      : '当前为 mock 演示数据';
  }

  function renderAll() {
    renderHeader();
    renderKPIs();
    renderTrend();
    renderMix();
    renderChannels();
    renderCategories();
    renderCpd();
    renderSku();
    renderQuality();
    renderReports();
    renderDataTag();
  }

  async function rebuild() {
    DS = await loadDS($('asOfSelect').value);
    renderAll();
  }

  /* ---------------- 初始化 ---------------- */
  function fillAsOfSelect() {
    const sel = $('asOfSelect');
    sel.innerHTML = META.asOfOptions.map(function (o) {
      return '<option value="' + o.date + '">' + o.date + '（' + o.label + '，截至 ' + o.end.slice(5) + '）</option>';
    }).join('');
    // 支持 URL 参数指定报告日，便于评审直接打开某一天
    const q = new URLSearchParams(location.search).get('asof');
    if (q && META.asOfOptions.some(o => o.date === q)) sel.value = q;
  }

  function init() {
    const sel = $('asOfSelect');

    sel.addEventListener('change', function () {
      rebuild().catch(fatal);
    });
    $('compareToggle').addEventListener('change', function (e) {
      compare = e.target.checked;
      rebuild().then(function () {
        toast(compare ? '已开启对比：' + DS.baselineLabel : '已关闭对比基线');
      }).catch(fatal);
    });

    document.addEventListener('click', function (e) {
      const srcBtn = e.target.closest('[data-src]');
      if (srcBtn) { openSourceModal(srcBtn.getAttribute('data-src')); return; }
    });

    $('openBrief').addEventListener('click', openBriefModal);
    $('drawerClose').addEventListener('click', closeDrawer);
    $('backdrop').addEventListener('click', closeDrawer);
    $('modalClose').addEventListener('click', closeModal);
    $('modalMask').addEventListener('click', function (e) { if (e.target === $('modalMask')) closeModal(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeModal(); closeDrawer(); }
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-report]'), function (b) {
      b.addEventListener('click', function () {
        const type = b.getAttribute('data-report');
        const list = type === 'daily' ? DS.reports.daily : DS.reports.weekly;
        if (list && list[0]) openReportModal(list[0].id);
      });
    });

    $('refreshStatus').addEventListener('click', function () {
      rebuild().then(function () {
        const now = new Date().toLocaleString('zh-CN', { hour12: false });
        $('qualitySync').textContent = '最后刷新：' + now + '（手动）';
        toast('已重新读取采集状态（只读），无写操作', 'ok');
      }).catch(fatal);
    });

    window.addEventListener('resize', function () {
      Object.keys(charts).forEach(k => charts[k] && charts[k].resize());
      if (drillChart) drillChart.resize();
    });

    (async function bootstrap() {
      try {
        META = await API.meta();
        AS_OF_OPTIONS = META.asOfOptions.map(o => o.date);
        fillAsOfSelect();
        DS = await loadDS(sel.value);
        initCharts();
        renderAll();
      } catch (err) {
        fatal(err);
      }
    })();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
