/* =========================================================
 * 京东自动化看板 · 一期（只读）Mock 数据层
 * 说明：所有数值均为演示用 Mock，口径按「当月1日 ~ 报告日前一天」累计重算。
 *      商品 → 品类映射尚未接入采集层，品类数据为 Mock 映射，页面已标注。
 * ========================================================= */
window.JDMock = (function () {
  'use strict';

  /* ---------- 渠道日指标（采集层已有 15 个渠道，含站外 / 全站推广） ---------- */
  const CHANNELS = [
    { id: 'ch01', name: '京准通 · 搜索推广', group: '站内', base: 245000, roi: 6.8, cpc: 2.15 },
    { id: 'ch02', name: '京准通 · 推荐广告', group: '站内', base: 182000, roi: 5.4, cpc: 0.86 },
    { id: 'ch03', name: '全站推广', group: '站内', base: 128000, roi: 7.2, cpc: 1.28 },
    { id: 'ch04', name: '站外 · 巨量引擎', group: '站外', base: 94000, roi: 3.1, cpc: 0.58 },
    { id: 'ch05', name: '站外 · 腾讯广告', group: '站外', base: 87000, roi: 3.6, cpc: 0.72 },
    { id: 'ch06', name: '京准通 · 购物触点', group: '站内', base: 76000, roi: 4.9, cpc: 0.74 },
    { id: 'ch07', name: '京东直投', group: '站内', base: 54000, roi: 4.2, cpc: 0.65 },
    { id: 'ch08', name: '站外 · 快手磁力', group: '站外', base: 52000, roi: 2.9, cpc: 0.49 },
    { id: 'ch09', name: '京准通 · 智能投放', group: '站内', base: 42000, roi: 5.8, cpc: 0.92 },
    { id: 'ch10', name: '站外 · 小红书', group: '站外', base: 36000, roi: 3.4, cpc: 0.63 },
    { id: 'ch11', name: '京东联盟 CPS', group: '站内', base: 31000, roi: 9.5, cpc: 0.35 },
    { id: 'ch12', name: '站外 · 百度营销', group: '站外', base: 24000, roi: 2.7, cpc: 0.55 },
    { id: 'ch13', name: '站外 · B 站', group: '站外', base: 23000, roi: 2.6, cpc: 0.52 },
    { id: 'ch14', name: '站外 · 微博', group: '站外', base: 16000, roi: 2.2, cpc: 0.44 },
    { id: 'ch15', name: '站外 · 知乎', group: '站外', base: 11000, roi: 2.4, cpc: 0.48 }
  ];

  /* ---------- 品类（Mock 映射，待采集层补 dim.sku_category_map） ---------- */
  const CATEGORIES = [
    { name: '手机通讯', share: 0.32, roi: 7.1, cpc: 1.62 },
    { name: '家用电器', share: 0.21, roi: 5.9, cpc: 1.18 },
    { name: '电脑办公', share: 0.14, roi: 4.6, cpc: 1.35 },
    { name: '个护清洁', share: 0.09, roi: 6.4, cpc: 0.58 },
    { name: '美妆护肤', share: 0.08, roi: 6.8, cpc: 0.86 },
    { name: '食品饮料', share: 0.07, roi: 5.2, cpc: 0.42 },
    { name: '运动户外', share: 0.05, roi: 4.4, cpc: 0.74 },
    { name: '母婴', share: 0.04, roi: 3.9, cpc: 0.68 }
  ];
  const MAPPED_RATE = 0.87; // 品类可归因消耗占渠道总消耗比例（Mock），其余为未映射

  /* ---------- SKU 明细（主推 / 新品专项） ---------- */
  const SKUS = [
    { id: 'sku01', name: 'Redmi Note 14 Pro 5G 12+256G', tag: '主推', category: '手机通讯', base: 42000, roi: 7.2, cpc: 2.05 },
    { id: 'sku02', name: '海尔 501L 十字对开门冰箱', tag: '主推', category: '家用电器', base: 31000, roi: 5.6, cpc: 1.42 },
    { id: 'sku03', name: '联想 小新 Pro 16 2026 锐龙版', tag: '主推', category: '电脑办公', base: 24000, roi: 4.9, cpc: 1.68 },
    { id: 'sku04', name: '珀莱雅 双抗精华 3.0 50ml', tag: '主推', category: '美妆护肤', base: 18000, roi: 6.1, cpc: 0.92 },
    { id: 'sku05', name: '安踏 氮科技 跑鞋 男款', tag: '主推', category: '运动户外', base: 12000, roi: 4.4, cpc: 0.78 },
    { id: 'sku06', name: '京东京造 智能电动牙刷 Pro', tag: '新品', category: '个护清洁', base: 16000, roi: 3.8, cpc: 0.66, onlineDays: 9 },
    { id: 'sku07', name: 'Redmi Book 14 2026 锐龙版', tag: '新品', category: '电脑办公', base: 11000, roi: 3.2, cpc: 1.35, onlineDays: 16 },
    { id: 'sku08', name: 'babycare 婴儿推车 轻便款', tag: '新品', category: '母婴', base: 8000, roi: 3.6, cpc: 0.81, onlineDays: 23 },
    { id: 'sku09', name: '东方树叶 900ml×12 整箱', tag: '新品', category: '食品饮料', base: 5000, roi: 5.2, cpc: 0.42, onlineDays: 31 }
  ];

  /* ---------- 品专（cpd.position，单独成区，不并入渠道 / 品类排名） ---------- */
  const CPD_POSITIONS = [
    { position: '1', name: '首页焦点图', cell: '第 1 屏 · 轮播首帧', base: 18000, exposure: 3200000, ctr: 0.0185 },
    { position: '2', name: '搜索品牌专区', cell: '搜索结果页 · 首屏', base: 13000, exposure: 1150000, ctr: 0.0420 },
    { position: '3', name: '品类首屏', cell: '品类页 · 首屏', base: 6000, exposure: 620000, ctr: 0.0260 },
    { position: '4', name: '品牌头条', cell: '信息流 · 头条位', base: 3000, exposure: 410000, ctr: 0.0310 },
    { position: '5', name: '频道通栏', cell: '频道页 · 通栏', base: 2000, exposure: 180000, ctr: 0.0120 }
  ];

  /* ---------- 工具 ---------- */
  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0) / 4294967295;
  }
  function jit(key, amp) { return 1 + (hash(key) * 2 - 1) * (amp == null ? 0.07 : amp); }
  function utc(s) { const p = s.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); }
  function fmt(t) {
    const d = new Date(t);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  function addDays(s, n) { return fmt(utc(s) + n * 86400000); }
  function monthStart(s) { return s.slice(0, 7) + '-01'; }
  function dayList(start, end) {
    const out = []; let t = utc(start); const e = utc(end);
    while (t <= e) { out.push(fmt(t)); t += 86400000; }
    return out;
  }
  function isWeekend(s) { const w = new Date(utc(s)).getUTCDay(); return w === 0 || w === 6; }
  function sum(arr, f) { return arr.reduce((a, x) => a + (f ? f(x) : x), 0); }

  /* 上月同期：日序对齐（月末不足取当月最后一天） */
  function prevMonthSameDay(s) {
    const p = s.split('-').map(Number);
    const y = p[0], m = p[1] - 1;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const day = Math.min(p[2], lastDay);
    return fmt(Date.UTC(y, m - 1, day));
  }

  /* 单实体单日指标：消耗随区间天数温和增长，站外周末上浮 */
  function dailyCost(base, key, dateStr, i, group) {
    let f = 1 + i * 0.010;
    if (isWeekend(dateStr)) f *= group === '站外' ? 1.14 : 1.05;
    return base * f * jit(key + dateStr, 0.07);
  }

  function buildChannel(c, dates) {
    const costSer = dates.map((d, i) => dailyCost(c.base, c.id, d, i, c.group));
    const cost = sum(costSer);
    const gmv = sum(costSer.map((v, i) => v * c.roi * jit('r' + c.id + dates[i], 0.10)));
    const clicks = sum(costSer.map((v, i) => v / (c.cpc * jit('c' + c.id + dates[i], 0.08))));
    return {
      id: c.id, name: c.name, group: c.group,
      cost: cost, gmv: gmv, clicks: clicks,
      roi: gmv / cost, cpc: cost / clicks,
      impressions: clicks * (32 + hash(c.id) * 12),
      series: costSer
    };
  }

  function buildCpd(dates) {
    const positions = CPD_POSITIONS.map((p) => {
      const costSer = dates.map((d, i) => dailyCost(p.base, 'cpd' + p.position, d, i, '站内'));
      const expSer = dates.map((d) => p.exposure * jit('e' + p.position + d, 0.09));
      const cost = sum(costSer);
      const exposure = sum(expSer);
      const clicks = sum(dates.map((d, i) => expSer[i] * p.ctr * jit('k' + p.position + d, 0.06)));
      return {
        position: p.position, name: p.name, cell: p.cell,
        cost: cost, exposure: exposure, clicks: clicks,
        ctr: clicks / exposure, cpc: cost / clicks,
        costSeries: costSer, expSeries: expSer
      };
    });
    const cost = sum(positions, p => p.cost);
    const exposure = sum(positions, p => p.exposure);
    const clicks = sum(positions, p => p.clicks);
    return {
      cost: cost, exposure: exposure, clicks: clicks,
      ctr: clicks / exposure, cpc: cost / clicks,
      positions: positions,
      series: dates.map((d, i) => sum(positions, p => p.costSeries[i]))
    };
  }

  function buildSku(s, dates) {
    const costSer = dates.map((d, i) => dailyCost(s.base, s.id, d, i, '站内'));
    const cost = sum(costSer);
    const gmv = sum(costSer.map((v, i) => v * s.roi * jit('r' + s.id + dates[i], 0.10)));
    const clicks = sum(costSer.map((v, i) => v / (s.cpc * jit('c' + s.id + dates[i], 0.08))));
    return {
      id: s.id, name: s.name, tag: s.tag, category: s.category,
      cost: cost, gmv: gmv, clicks: clicks, roi: gmv / cost, cpc: cost / clicks,
      onlineDays: s.onlineDays || null, series: costSer
    };
  }

  /* 区间聚合：渠道 + 品专 + 大盘 */
  function aggregate(dates) {
    const channels = CHANNELS.map(c => buildChannel(c, dates)).sort((a, b) => b.cost - a.cost);
    const channelTotal = sum(channels, c => c.cost);
    channels.forEach(c => { c.share = c.cost / channelTotal; });
    const cpd = buildCpd(dates);
    const cpdGmv = cpd.cost * 4.2; // 品专引导成交 Mock 系数
    const cost = channelTotal + cpd.cost;
    const gmv = sum(channels, c => c.gmv) + cpdGmv;
    const clicks = sum(channels, c => c.clicks) + cpd.clicks;
    return {
      channels: channels, channelTotal: channelTotal, cpd: cpd,
      totals: { cost: cost, gmv: gmv, clicks: clicks, roi: gmv / cost, cpc: cost / clicks }
    };
  }

  /* ---------- 采集任务状态 ---------- */
  function buildStatus(asOf, days) {
    const sync = asOf + ' 07:40';
    const defs = [
      { ch: '搜索推广' }, { ch: '推荐广告' }, { ch: '购物触点' }, { ch: '京东直投' },
      { ch: '全站推广' }, { ch: '智能投放' }, { ch: '联盟 CPS' }, { ch: '巨量引擎' },
      { ch: '腾讯广告' }, { ch: '快手磁力' },
      { ch: '小红书', kind: 'delay', note: '接口返回延迟 42 min，自动重试 1 次后成功' },
      { ch: '百度营销' }, { ch: '知乎' },
      { ch: '微博', kind: 'warn', note: '12-06 单日数据缺失，已按该渠道本月均值回补' },
      { ch: 'B 站' }
    ];
    return defs.map((d, i) => {
      const status = d.kind === 'delay' ? '延迟' : d.kind === 'warn' ? '异常' : '成功';
      const expected = 15 * days;
      return {
        name: d.ch,
        status: status,
        lastSync: status === '成功' ? sync : (status === '延迟' ? asOf + ' 08:22' : asOf + ' 07:58'),
        rows: status === '异常' ? expected - 1 : expected,
        expectedRows: expected,
        latency: status === '成功' ? (6 + Math.round(hash(d.ch) * 26)) + ' min' : (status === '延迟' ? '42 min' : '18 min'),
        note: d.note || '—'
      };
    });
  }

  /* ---------- 质量校验 ---------- */
  function buildQuality(ds) {
    const gap = Math.abs(ds.cpd.cost + ds.channelTotal - ds.totals.cost) / ds.totals.cost;
    return {
      completeness: 0.964,
      rules: [
        { name: '渠道日表行数完整性', rule: '15 渠道 × 统计天数，行数应满额', result: '通过', level: 'ok', detail: ds.days + ' 天 × 15 渠道 = ' + ds.days * 15 + ' 行，实收 ' + (ds.days * 15 - 1) + ' 行（微博缺 1 行已回补）' },
        { name: '消耗三表勾稽', rule: '渠道合计 + 品专合计 = 大盘消耗，差异 ≤ 0.5%', result: '通过', level: 'ok', detail: '差异 ' + (gap * 100).toFixed(2) + '%' },
        { name: '品专曝光 / 点击逻辑', rule: '点击 ≤ 曝光，CTR ∈ (0, 10%)', result: '通过', level: 'ok', detail: 'CTR ' + (ds.cpd.ctr * 100).toFixed(2) + '%，5 个位置全部通过' },
        { name: '站外 · 微博单日缺失', rule: '任一渠道缺失日期需标注', result: '预警', level: 'warn', detail: '12-06 缺失，已按渠道均值回补，对消耗占比影响 < 0.1%' },
        { name: '商品 → 品类映射覆盖率', rule: 'SKU 需 100% 命中品类维度', result: '未通过', level: 'error', detail: '当前覆盖率 0%，品类 TOP5 为 Mock 映射，映射表接入后需重算' }
      ],
      missing: [
        { field: 'dim.sku_category_map', desc: '商品 → 品类映射表', impact: '品类 TOP5、品类消耗占比、品类 ROI / CPC 均为 Mock 演示数据' },
        { field: 'attr.sku_new_pool', desc: '新品标识与上架天数', impact: '新品名单暂以人工维护清单为准（示例 4 个 SKU）' }
      ]
    };
  }

  /* ---------- 报告记录 ---------- */
  function buildReports(asOf) {
    const d = (n) => addDays(asOf, -n);
    return {
      daily: [
        { id: 'R-D-' + d(1), type: '日报', period: d(1).slice(5) + ' 累计', range: monthStart(asOf) + ' ~ ' + d(1), createdAt: d(1) + ' 08:10', status: '已生成', size: '184 KB' },
        { id: 'R-D-' + d(2), type: '日报', period: d(2).slice(5) + ' 累计', range: monthStart(asOf) + ' ~ ' + d(2), createdAt: d(2) + ' 08:10', status: '已生成', size: '181 KB' },
        { id: 'R-D-' + d(3), type: '日报', period: d(3).slice(5) + ' 累计', range: monthStart(asOf) + ' ~ ' + d(3), createdAt: d(3) + ' 08:10', status: '已生成', size: '180 KB' }
      ],
      weekly: [
        { id: 'R-W-51', type: '周报', period: 'W51（12-08 ~ 12-14）', range: '2026-12-01 ~ 2026-12-14', createdAt: '2026-12-15 09:05', status: '已生成', size: '1.2 MB' },
        { id: 'R-W-50', type: '周报', period: 'W50（12-01 ~ 12-07）', range: '2026-12-01 ~ 2026-12-07', createdAt: '2026-12-08 09:02', status: '已生成', size: '1.1 MB' }
      ]
    };
  }

  /* ---------- 主构建 ---------- */
  function build(asOf) {
    const start = monthStart(asOf);
    const end = addDays(asOf, -1);
    const dates = dayList(start, end);

    // 同比基线：优先复用历史周报的同口径区间（整体前移 7 天）；跨月时回落为上月同期日序对齐
    const shift7 = dates.map(d => addDays(d, -7));
    const crossesMonth = shift7.some(d => d.slice(0, 7) !== start.slice(0, 7));
    const baseDates = crossesMonth ? dates.map(prevMonthSameDay) : shift7;
    const baselineLabel = crossesMonth
      ? '上月同期（' + baseDates[0].slice(5) + ' ~ ' + baseDates[baseDates.length - 1].slice(5) + '）'
      : '上期同口径（' + baseDates[0].slice(5) + ' ~ ' + baseDates[baseDates.length - 1].slice(5) + '）';

    const cur = aggregate(dates);
    const base = aggregate(baseDates);
    const baseMap = {};
    base.channels.forEach(c => { baseMap[c.id] = c; });

    // 品类：Mock 映射（等映射表接入后由采集层给出真实值）
    const mappedTarget = cur.channelTotal * MAPPED_RATE;
    const raw = CATEGORIES.map(c => ({ name: c.name, roi: c.roi, cpc: c.cpc, w: c.share * jit('cat' + c.name + end, 0.06) }));
    const wSum = sum(raw, r => r.w);
    const categories = raw.map(r => {
      const cost = mappedTarget * r.w / wSum;
      const clicks = cost / r.cpc;
      const gmv = cost * r.roi * jit('catr' + r.name, 0.05);
      return { name: r.name, cost: cost, clicks: clicks, gmv: gmv, roi: gmv / cost, cpc: cost / clicks, share: cost / mappedTarget };
    }).sort((a, b) => b.cost - a.cost);
    const unmappedCost = cur.channelTotal - mappedTarget;

    // SKU 专项
    const curSkus = SKUS.map(s => buildSku(s, dates));
    const baseSkus = {};
    SKUS.forEach(s => { baseSkus[s.id] = buildSku(s, baseDates); });
    curSkus.forEach(s => { s.prevCost = baseSkus[s.id].cost; s.delta = s.cost / s.prevCost - 1; });
    const mainSkus = curSkus.filter(s => s.tag === '主推').sort((a, b) => b.cost - a.cost);
    const newSkus = curSkus.filter(s => s.tag === '新品').sort((a, b) => b.cost - a.cost);

    const mainCost = sum(mainSkus, s => s.cost);
    const newCost = sum(newSkus, s => s.cost);
    const prevMainCost = sum(mainSkus, s => s.prevCost);
    const prevNewCost = sum(newSkus, s => s.prevCost);
    const grandTotal = cur.totals.cost;

    // 累计趋势（本期 vs 基线，按天对齐）
    const trend = [];
    let acc = 0, bAcc = 0;
    dates.forEach((d, i) => {
      const dayCost = sum(cur.channels, c => c.series[i]) + cur.cpd.series[i];
      acc += dayCost;
      const bDay = baseDates[i]
        ? sum(base.channels, c => c.series[i]) + base.cpd.series[i]
        : 0;
      bAcc += bDay;
      trend.push({ date: d, dayCost: dayCost, cum: acc, baseCum: bAcc, baseDay: bDay });
    });

    const ds = {
      asOf: asOf, start: start, end: end, days: dates.length,
      dates: dates, trend: trend, baselineLabel: baselineLabel,
      baseStart: baseDates[0], baseEnd: baseDates[baseDates.length - 1],
      channels: cur.channels, channelTotal: cur.channelTotal,
      baseChannels: baseMap, baseChannelTotal: base.channelTotal,
      categories: categories, mappedCost: mappedTarget, unmappedCost: unmappedCost,
      mappedRate: MAPPED_RATE,
      cpd: cur.cpd, baseCpd: base.cpd,
      grandTotal: grandTotal, totals: cur.totals, baseTotals: base.totals,
      mainSkus: mainSkus, newSkus: newSkus,
      skuSummary: {
        mainCost: mainCost, mainShare: mainCost / grandTotal,
        mainRoi: sum(mainSkus, s => s.gmv) / mainCost,
        mainCpc: mainCost / sum(mainSkus, s => s.clicks),
        mainDelta: mainCost / prevMainCost - 1,
        prevMainCost: prevMainCost,
        newCost: newCost, newShare: newCost / grandTotal,
        newRoi: sum(newSkus, s => s.gmv) / newCost,
        newCpc: newCost / sum(newSkus, s => s.clicks),
        newDelta: newCost / prevNewCost - 1,
        prevNewCost: prevNewCost,
        newCount: newSkus.length,
        regularCost: Math.max(grandTotal - mainCost - newCost - cur.cpd.cost, 0)
      },
      stationMix: {
        inside: sum(cur.channels.filter(c => c.group === '站内'), c => c.cost),
        outside: sum(cur.channels.filter(c => c.group === '站外'), c => c.cost),
        cpd: cur.cpd.cost
      },
      status: buildStatus(asOf, dates.length),
      reports: buildReports(asOf),
      lastSync: asOf + ' 07:40'
    };
    ds.quality = buildQuality(ds);
    return ds;
  }

  return {
    build: build,
    CHANNELS: CHANNELS,
    CATEGORIES: CATEGORIES,
    SKUS: SKUS,
    CPD_POSITIONS: CPD_POSITIONS,
    addDays: addDays,
    dayList: dayList,
    monthStart: monthStart
  };
})();
