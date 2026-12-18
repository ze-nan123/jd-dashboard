#!/usr/bin/env node
/**
 * roi_adjust_card.js —— 关键词出价 / 人群溢价 卡片（卡片 JSON 2.0，带输入框）
 *
 * 卡片结构（用户定稿 · v2 计划后直接带输入框）：
 *   汇总（合计花费 / 成交 / ROI / 覆盖对象数）
 *   ── 🔻 低效 · 降出价/降溢价（N 个）        ← 红色 18px
 *   1. **对象名**  消耗 · 成交 · ROI · 当前值 → 建议值
 *      [ 输入框 ]（全部 N 个单元）             ← 仅当该对象还有单元没展开时才出现
 *      └ 计划A · 消耗 · 出价 ¥0.80 → ¥0.40
 *        [ 输入框：0.80 ｜ 建议 ¥0.40 ]        ← 紧跟计划行，只改这个计划
 *        [ 应用此计划 ]
 *      └ 计划B …
 *   ── 🔺 高效 · 提价/提溢价（M 个）
 *   📋 完整明细（折叠，纯文本，只读）
 *
 * 输入框一律用 form + input + form_action_type=submit（回调里从 action.form_value 取值）：
 *   对象级 → name s_kw_<idx>@token      （写该对象全部单元）
 *   计划级 → name s_pk_<idx>_<j>@token  （只写该计划/单元，j = 消耗 TOP N 里的序号）
 * 折叠面板不能内嵌 form（飞书硬限制），故折叠区只用纯文本。
 *
 * 目标值：自动建议 = 当前 × clamp(ROI/8, 50%~90%)（降）、当前 × 分档 15%~50%（提）。
 * 用户填多少写多少；计划级按钮按其自身的当前值套同一比例。
 */
'use strict';

const APPROVE_BASE = 'http://127.0.0.1:8765/api/roi-approve';
const MAX_ELS = Number(process.env.CARD_MAX_ELS) || 194;   // 实测：真实元素 192 可发、200 被拒   // 卡片 2.0 单卡上限 200，留余量（可用环境变量试算）
const TOPN = 3;                      // 每个对象展开消耗前 N 个计划

function money(v) {
  return '¥' + (Math.round((Number(v) || 0) * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function roi(v) { return (Math.round((Number(v) || 0) * 100) / 100).toFixed(2); }
function pt(v) { return '¥' + (Number(v) || 0).toFixed(2); }
function pc(v) { return '+' + Math.round(Number(v) || 0) + '%'; }

/* ---------------- 元素工厂 ---------------- */

function div2(md) { return { tag: 'div', text: { tag: 'lark_md', content: md } }; }
/** 正文用 markdown 组件：只占 1 个元素（div + lark_md 要占 2 个），省下来的额度留给每个计划的输入框 */
function md2(md) { return { tag: 'markdown', content: md }; }
function hr2() { return { tag: 'hr' }; }

/** 四张卡的定稿名称：低效=绿、高效=红。header.title 只接受 plain_text（lark_md/markdown 会报 200621），
 *  所以颜色只能放在正文首行的 markdown 里，header 保留同名纯文本。 */
const TITLES = {
  kw: { down: '关键词低效降价', up: '关键词高效提价' },
  dmp: { down: '人群低效降溢价', up: '人群高效提溢价' }
};
const TITLE_COLOR = { down: 'green', up: 'red' };
function cardName(kind, direction) {
  return TITLES[kind === 'dmp' ? 'dmp' : 'kw'][direction === 'up' ? 'up' : 'down'];
}

/** 分区标题：markdown 组件才有 text_size（heading-3 = 18px），红字 + 加粗 */
function sectionTitle(text, color) {
  return {
    tag: 'markdown',
    content: "**<font color='" + (color || 'red') + "'>" + text + "</font>**",
    text_size: 'heading-3'
  };
}

/** 一个对象的「输入框 + 应用」行（写该对象全部单元）
 *  卡片 2.0 里整张卡的内容被**一个外层 form** 包住（这样才塞得进折叠面板），
 *  因此这里只出 column_set，不能再嵌套 form；按钮仍靠 name 里的 kind/idx/token 定位。 */
function formOf(kind, idx, defaultValue, placeholder, alreadyDone, token, btnTxt) {
  const suffix = '@' + token;
  const input = {
    tag: 'input', name: 'v_' + kind + '_' + idx + suffix,
    placeholder: { tag: 'plain_text', content: placeholder },
    default_value: alreadyDone ? '' : String(defaultValue),
    max_length: 8
  };
  const button = {
    tag: 'button', name: 's_' + kind + '_' + idx + suffix,
    text: { tag: 'plain_text', content: alreadyDone ? '✅ 已调整（可再次填入）' : (btnTxt || '应用') },
    type: alreadyDone ? 'default' : 'primary',
    form_action_type: 'submit'
  };
  return {
    tag: 'column_set', flex_mode: 'none', horizontal_spacing: 'small',
    columns: [
      { tag: 'column', width: 'weighted', weight: 5, elements: [input] },
      { tag: 'column', width: 'weighted', weight: 2, elements: [button] }
    ]
  };
}

/** 计划行的「输入框 + 应用」列行（手机端可读性定稿 2026-12-13）
 *  旧版把 数据 markdown + input + button 塞进同一 column_set，手机上数据文案把输入框挤出屏幕，
 *  右侧输入框和应用按钮只剩一条窄边、根本点不到。现在数据单独一行全宽展示（调用方另 push
 *  md2(plainData)），这里只出「输入框 + 应用」两列，手机上两列各占约 2/3、1/3，看得清也点得到。
 *  外层 form 已包住整卡内容（折叠面板只能这样塞表单），所以这里直接出 column_set，不再嵌 form。
 *  name 里编 i（对象序号）/ j（该对象消耗 TOP N 中的序号），回调侧据此还原计划。
 *  不放 placeholder：placeholder 也占 1 个元素，建议值已写在上方数据行里。 */
function planRowFormOf(kind, i, j, dataText, curVal, doneVal, up, token) {
  const isKw = kind === 'kw';
  const suffix = '@' + token;
  const tag = i + '_' + j;
  const input = {
    tag: 'input',
    name: 'v_pk_' + tag + suffix,
    default_value: String(doneVal != null ? doneVal : curVal),
    max_length: 8
  };
  const button = {
    tag: 'button',
    name: 's_pk_' + tag + suffix,
    text: { tag: 'plain_text', content: doneVal != null ? '✅ 已改' : '应用' },
    type: doneVal != null ? 'default' : (up ? 'primary' : 'danger'),
    form_action_type: 'submit'
  };
  return {
    tag: 'column_set',
    flex_mode: 'none',
    horizontal_spacing: 'small',
    columns: [
      // 数据行已由调用方单独 push（全宽、不折行）；这里只留输入框 + 应用，手机端不再被挤掉
      { tag: 'column', width: 'weighted', weight: 3, vertical_align: 'center', elements: [input] },
      { tag: 'column', width: 'weighted', weight: 2, vertical_align: 'center', elements: [button] }
    ]
  };
}

/** items 按方向分组；单方向批次（无 dir 字段）回落到 fallback */
function splitByDir(items, fallback) {
  const down = [], up = [];
  for (const it of (items || [])) {
    const d = it.dir || fallback || 'down';
    (d === 'up' ? up : down).push(it);
  }
  return { down: down, up: up, both: down.length > 0 && up.length > 0 };
}

/** 计划/单元唯一键（卡片标记已调整 & 回调定位共用） */
function memberKey(m) { return String(m.campaignId || 0) + ':' + String(m.groupId || 0); }

/** 该对象本次的调整比例（降为 1-pct，提为 1+pct）；人群直接用「建议溢价/当前溢价」 */
function ratioOf(kind, x, dir) {
  if (kind !== 'kw') {
    const cur = Number(x.premium) || 0;
    const np = Number(x.newPremium) || 0;
    if (cur > 0 && np > 0) return np / cur;
    return 1;
  }
  const pct = dir === 'up'
    ? Number(x.upPct != null ? x.upPct : Math.abs(x.cutPct || 0))
    : Number(x.cutPct != null ? x.cutPct : Math.abs(x.upPct || 0));
  return dir === 'up' ? 1 + pct / 100 : 1 - pct / 100;
}

/** 单个计划/单元的「当前值 → 建议值」 */
function planVals(kind, x, m, dir) {
  const ratio = ratioOf(kind, x, dir);
  if (kind === 'kw') {
    const cur = Number(m.pcBid) > 0 ? Number(m.pcBid) : Number(x.bid) || 0.1;
    const sug = Math.min(100, Math.max(0.1, Math.round(cur * ratio * 10) / 10));
    return { cur: cur, sug: sug, txt: pt(cur) + '→' + pt(sug) };
  }
  const cur = Number(m.premium) > 0 ? Number(m.premium) : (Number(x.premium) || 10);
  const sug = Math.min(1000, Math.max(10, Math.round(cur * ratio)));
  return { cur: cur, sug: sug, txt: pc(cur) + '→' + pc(sug) };
}

/** 按消耗降序的全部计划/单元（卡片渲染与回调定位共用同一排序，务必只改这里） */
function allMembers(x) {
  const ms = (x.members || []).slice();
  ms.sort((a, b) => (Number(b.spend) || 0) - (Number(a.spend) || 0));
  return ms;
}

/** 消耗前 N 个计划/单元（不可写的也展示，只是不出输入框） */
function topMembers(x) { return allMembers(x).slice(0, TOPN); }

/** 该计划/单元是否支持写回：关键词要有 keywordId；人群只有购物触点/推荐(16777216)真实落库 */
function writableMember(kind, m) {
  if (kind === 'kw') return Number(m.keywordId) > 0;
  return Number(m.businessType) === 16777216;
}

/** 递归统计卡片元素/组件数（飞书 2.0 单卡硬上限 200，含嵌套） */
function countEls(n) {
  if (!n || typeof n !== 'object') return 0;
  if (Array.isArray(n)) return n.reduce((s, x) => s + countEls(x), 0);
  let k = n.tag ? 1 : 0;
  for (const key of ['elements', 'actions', 'columns', 'text', 'header', 'fields', 'placeholder', 'label', 'title']) if (n[key]) k += countEls(n[key]);
  return k;
}

/* ---------------- 统一渲染 ---------------- */

function buildBody(kind, pending, mode, adjusted, fallbackDir, cardTitle) {
  const isKw = kind === 'kw';
  const unit = isKw ? '出价' : '溢价';
  const downTxt = isKw ? '降出价' : '降溢价';
  const upTxt = isKw ? '提价' : '提溢价';
  const objTxt = isKw ? '关键词' : '人群包';
  const els = [];
  const done = adjusted || {};                       // 对象级已调整
  const donePlan = pending.appliedMembers || {};     // 计划级已调整 { 'campaignId:groupId': {value,at} }
  const items = pending.items || [];
  const token = pending.token || '';

  // ---- 汇总 ----
  const spend = items.reduce((s, x) => s + (Number(x.spend) || 0), 0);
  const gmv = items.reduce((s, x) => s + (Number(x.gmv) || 0), 0);

  // 卡名（含日期）改由 header 承担 —— header 有底色条（与 SKU 卡一致），正文不再重复一遍卡名。
  // header.title 只受 plain_text（不能着色），所以方向色放在正文第一行的口径上。
  const gd = pending.guard || {};
  const goal = Number(gd.goalRoi) || 8;
  const dirSet = new Set(items.map(x => x.dir || fallbackDir || 'down'));
  if (items.length) {
    const d = dirSet.has('up') && !dirSet.has('down') ? 'up' : 'down';
    const hint = d === 'up'
      ? '🔺 花费 ≤ ' + money(gd.maxSpend != null ? gd.maxSpend : 300) + ' 且 ROI ≥ ' + goal + '（高效提' + unit + '）'
      : '🔻 消耗 ≥ ' + money(gd.minSpend != null ? gd.minSpend : 100) + ' 且 ROI < ' + goal + '（低效降' + unit + '）';
    els.push({
      tag: 'markdown',
      content: "<font color='" + TITLE_COLOR[d] + "'>**" + hint + '**</font>'
    });
  }

  els.push(md2('账号：' + (pending.account || '当前账号') +
    '\n区间：' + (pending.range && pending.range.start) + ' ~ ' + (pending.range && pending.range.end) +
    '（T-' + (pending.lookbackDays || 7) + ' ~ 当天，含当日）'));
  if (items.length) {
    els.push(md2('**合计花费 ' + money(spend) + ' ｜ 成交 ' + money(gmv) + ' ｜ ROI ' + roi(spend > 0 ? gmv / spend : 0) + '**' +
      '\n覆盖 ' + items.length + ' 个' + objTxt + ' · 每个展开消耗前 ' + TOPN + ' 个计划'));
  }
  els.push(hr2());
  const foldFrom = els.length;          // 这一行之后的所有内容（对象/计划/明细）都进折叠面板

  if (!items.length) {
    els.push(md2('🟢 本轮无待处理' + objTxt));
    return { elements: els, stats: { forms: 0, plans: 0, cut: 0, both: false } };
  }

  const g = splitByDir(items, fallbackDir);
  const both = g.both;
  const ordered = [];
  if (both) {
    for (const x of g.down) ordered.push({ x: x, dir: 'down' });
    for (const x of g.up) ordered.push({ x: x, dir: 'up' });
  } else {
    for (const x of items) ordered.push({ x: x, dir: x.dir || fallbackDir || 'down' });
  }

  els.push(md2((both
    ? '**本卡含两类：🔻 低效' + downTxt + ' ' + g.down.length + ' 个 ／ 🔺 高效' + upTxt + ' ' + g.up.length + ' 个**'
    : '**候选清单（' + (ordered[0] && ordered[0].dir === 'up'
      ? '按 ROI 排序，建议值为提' + unit + '参考）'
      : '按消耗排序，建议值仅供参考）') + '**') +
    '\n每行一个计划：上一行 消耗/成交/ROI 与「当前值→建议值」，下一行 输入框 + 应用（只改这一个计划）；卡片原地更新、不跳页。'));

  // ---- 版式预算：每个计划两行（①计划名 ②数据全宽 ③输入框/应用行），带表单再加 6 个 ----
  const planCostFlat = 2;   // 计划名 markdown + 数据 markdown
  const planCostForm = 6;   // column_set + 2 列 + input + button + button.text（数据行已独立，不再占列）
  let fixed = countEls(els);
  let plansTotal = 0;
  ordered.forEach((entry, ii) => {
    const x = entry.x;
    fixed += 1;                                                                    // 对象标题
    if (both && (ii === 0 || entry.dir !== ordered[ii - 1].dir)) fixed += 1;        // 分区标题
    if (mode === 'callback' && (x.members || []).length > TOPN) fixed += 7;         // 对象级输入行（含 placeholder）
    else if (mode !== 'callback') fixed += 1;
    plansTotal += topMembers(x).length;
  });
  fixed += plansTotal * planCostFlat;                                              // 完整明细块已删除，不再预留额度

  // 名额分配：先保每个对象消耗第 1 的计划，再第 2、第 3，按剩余预算截断
  const allowed = new Set();
  let formQuota = Math.floor(Math.max(0, MAX_ELS - fixed) / planCostForm);
  if (mode === 'callback') {
    const cand = [];
    ordered.forEach((entry, ii) => {
      topMembers(entry.x).forEach((m, j) => {
        if (writableMember(kind, m)) cand.push({ id: ii + '_' + j, i: ii, j: j });
      });
    });
    cand.sort((a, b) => a.j - b.j || a.i - b.i);
    for (const c of cand) { if (formQuota <= 0) break; allowed.add(c.id); formQuota--; }
  }

  let count = els.length, cut = 0, forms = 0, plans = 0, seq = 0, noForm = 0;
  const upgrades = [];      // 被预算挤掉输入框的计划，构建完后再按真实剩余额度补回

  ordered.forEach((entry, i) => {
    const x = entry.x;
    const up = entry.dir === 'up';
    const isDone = !!done[x.key];

    // 分区标题（仅在两个方向都有时出现）：红字 + 加粗 + 18px
    if (both && (i === 0 || entry.dir !== ordered[i - 1].dir)) {
      els.push(sectionTitle(up
        ? '🔺 高效 · ' + upTxt + '（' + g.up.length + ' 个）'
        : '🔻 低效 · ' + downTxt + '（' + g.down.length + ' 个）'));
      count++;
    }

    // 对象标题 +（必要时）对象级表单 + 该对象消耗 TOP N 的计划
    const mems = topMembers(x);
    const needObjForm = mode === 'callback' && (x.members || []).length > TOPN;
    if (count + 1 + mems.length * planCostFlat + (needObjForm ? 5 : 0) > MAX_ELS) { cut++; return; }

    seq++;
    let head;
    if (isKw) {
      const pctTxt = up
        ? '（提 ' + (x.upPct != null ? x.upPct : Math.abs(x.cutPct || 0)) + '%）'
        : '（降 ' + (x.cutPct != null ? x.cutPct : Math.abs(x.upPct || 0)) + '%）';
      head = '**' + seq + '.** **' + x.word + '**' + (x.multi ? '　' + x.units + ' 个单元' : '') +
        (isDone ? '　✅ 已调整为 ' + pt(done[x.key].value) : '') +
        '\n　　消耗 ' + money(x.spend) + ' · 成交 ' + money(x.gmv) + ' · ROI ' + roi(x.roi) +
        '\n　　当前出价 ' + pt(x.bid) + ' → 建议 ' + pt(x.newBid) + pctTxt;
    } else {
      const prem = Number(x.premium) || 0;
      const np = Number(x.newPremium) || 0;
      const downPct = prem > 0 ? Math.round((1 - np / prem) * 100) : 0;
      const pctTxt = up
        ? '（提 ' + (x.upPct != null ? x.upPct : Math.abs(downPct)) + '%）'
        : '（降 ' + downPct + '%）';
      head = '**' + seq + '.** **' + String(x.name || '').slice(0, 20) + '**' +
        (x.btList ? '　' + x.btList : '') + (x.multi ? '　' + x.units + ' 个可写单元' : '') +
        (isDone ? '　✅ 已调整为 ' + Math.round(done[x.key].value) + '%' : '') +
        '\n　　消耗 ' + money(x.spend) + ' · 成交 ' + money(x.gmv) + ' · ROI ' + roi(x.roi) +
        '\n　　当前溢价 ' + pc(prem) + ' → 建议 ' + pc(np) + pctTxt;
    }
    els.push(md2(head));
    count++;

    // 对象级输入框：只在该对象还有单元没展开时才给（一次写全部单元），放在计划行之前，不沉底
    if (needObjForm) {
      const dimTxt = (x.members || []).length + ' 个' + (isKw ? '单元' : '可写单元');
      els.push(formOf(kind, i, isKw ? x.bid : Math.round(Number(x.premium) || 0),
        isKw ? '改全部 ' + dimTxt + ' 的出价，如 0.50' : '改全部 ' + dimTxt + ' 的溢价，如 25（%）',
        isDone, token, '应用（全部 ' + dimTxt + '）'));
      count += 7; forms++;
    } else if (mode !== 'callback') {
      els.push({
        tag: 'action', actions: [{
          tag: 'button',
          text: { tag: 'plain_text', content: '填写「' + String(isKw ? x.word : x.name || '').slice(0, 8) + '」新' + unit },
          type: isDone ? 'default' : (up ? 'primary' : 'danger'),
          url: APPROVE_BASE + '?token=' + token + '&focus=' + encodeURIComponent(x.key)
        }]
      });
      count++; forms++;
    }

    // 每个计划占两行：第一行只有计划名，第二行是「数据（左）+ 输入框/应用（右）」
    mems.forEach((m, j) => {
      const ok2 = writableMember(kind, m);
      const pv = planVals(kind, x, m, entry.dir);
      const mk = memberKey(m);
      const mDone = donePlan[mk];
      const nameTxt = String(m.campaignName || m.campaignId) + (m.groupName ? '／' + m.groupName : '');
      const valTxt = ok2 ? pv.txt : (isKw ? pt(m.pcBid || 0) : pc(m.premium || 0)) + '（该单元不支持写回）';
      const mGmv = Number(m.gmv) || 0;
      const mRoi = Number(m.spend) > 0 ? mGmv / Number(m.spend) : 0;
      const withForm = ok2 && mode === 'callback' && allowed.has(i + '_' + j);
      // 一行展示：紧凑写法（notation 字号）+ 右侧输入框/应用，避免列内折行把输入框挤到下一行
      const plainData = money(m.spend) + '·成交' + money(mGmv) + '·ROI ' + roi(mRoi) +
        ' · ' + valTxt +
        (mDone ? ' · ✅' + (isKw ? pt(mDone.value) : pc(mDone.value)) : '');
      const dataMd = md2(plainData + (!ok2 ? '' : (withForm ? '' : '　（只读）')));

      els.push(md2('计划 **' + nameTxt + '**'));
      count++;
      // 数据行一律全宽单独占一行（手机端先看全数据，再看输入框/应用，不再挤同一行）
      els.push(dataMd);
      count++;
      if (withForm) {
        els.push(planRowFormOf(kind, i, j, plainData, pv.cur, mDone ? mDone.value : null, up, token));
        count += planCostForm;
        plans++; forms++;
      } else if (ok2 && mode === 'callback') {
        noForm++;
        upgrades.push({ pos: els.length, i: i, j: j, plainData: plainData, cur: pv.cur, doneVal: mDone ? mDone.value : null, up: up });
      }
    });
  });

  // 预算预估偏保守：按真实剩余额度把「（只读）」的计划补回输入框（多给 6 个余量）
  // 新结构数据行已独立，输入框行要「插入」到数据行之后；按 pos 倒序插，避免前面的下标被挪动。
  let realNow = countEls(els);
  upgrades.sort((a, b) => b.pos - a.pos);
  for (const u of upgrades) {
    if (realNow + planCostForm > MAX_ELS - 6) continue;
    els.splice(u.pos, 0, planRowFormOf(kind, u.i, u.j, u.plainData, u.cur, u.doneVal, u.up, token));
    realNow += planCostForm;
    forms++; plans++; noForm--;
  }

  if (cut) els.push(md2('…另有 ' + cut + ' 个对象未在卡片内展开（元素上限）'));
  if (noForm) els.push(md2('…另有 **' + noForm + '** 个计划只展示、没排上输入框（卡片元素上限），可在网页确认页调整'));

  // 元素数兜底：万一超限，从尾部把「输入框 + 应用」行删掉（数据行在上方已独立保留，外层 form 不拆）
  let total = countEls(els);
  if (total > MAX_ELS) {
    let dropped = 0;
    for (let i = els.length - 1; i >= foldFrom && total > MAX_ELS - 6; i--) {
      const e = els[i];
      if (!e || e.tag !== 'column_set') continue;
      const cols = e.columns || [];
      if (!cols.some(c => (c.elements || []).some(el => el.tag === 'input'))) continue;
      els.splice(i, 1);                            // 整行删掉；上方全宽数据行保留，用户仍看得到数值
      total = countEls(els);
      forms--; plans--; dropped++;
    }
    if (dropped) els.push(md2('…另有 ' + dropped + ' 个计划的输入框被裁掉（卡片元素已达上限）'));
  }

  // 完整明细（全部单元只读长列表）按用户要求已删除：卡片只保留可调整的对象/计划，
  // 群内不再重复一遍全量数据。未排上输入框的计划仍在上面以只读文本展示。

  // ---- 折叠：标题 + 账号/区间 + 合计花费 之外的内容全部收进一个折叠面板（默认收起）----
  if (mode === 'callback') {
    const inner = els.splice(foldFrom);
    const anyDone = Object.keys(done).length + Object.keys(donePlan || {}).length > 0;
    els.push({
      tag: 'form',
      name: 'f_all@' + token,
      elements: [{
        tag: 'collapsible_panel',
        expanded: anyDone,                      // 动过一次后保持展开，避免刷新后弹回收起
        background_color: 'grey',
        border: { color: 'grey', corner_radius: '5px' },
        padding: '8px 8px 8px 8px',
        vertical_spacing: '8px',
        header: {
          title: {
            tag: 'plain_text',
            content: '📋 展开调整（' + items.length + ' 个' + objTxt + ' / ' + plans + ' 个计划' +
              (noForm ? '，' + noForm + ' 个只读' : '') + (cut ? '，' + cut + ' 个未展开' : '') + '）'
          },
          icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
          icon_position: 'right',
          icon_expanded_angle: -180
        },
        elements: inner
      }]
    });
    count += 2;
  }

  return { elements: els, stats: { forms: forms, plans: plans, cut: cut, noForm: noForm, both: both, els: count } };
}

/* ---------------- 兼容旧接口 ---------------- */

function kwBlocks(pending, mode, adjusted, direction) {
  return buildBody('kw', pending, mode, adjusted, direction);
}
function dmpBlocks(pending, mode, adjusted, direction) {
  return buildBody('dmp', pending, mode, adjusted, direction);
}

/* ---------------- 卡片装配 ---------------- */

/**
 * @param {'kw'|'dmp'} kind
 * @param {Object} pending  items 可带 dir；pending.direction 可为 'both'
 * @param {Object} opts { mode:'callback'|'url', adjusted:{key:{value,at}}, title, direction }
 */
function buildAdjustCard(kind, pending, opts) {
  const o = opts || {};
  const mode = o.mode === 'callback' ? 'callback' : 'url';
  const direction = o.direction || pending.direction || 'down';
  const hasItems = (pending.items || []).length > 0;
  const isKw = kind === 'kw';
  const defTitle = cardName(kind, direction);
  const title = o.title || (defTitle + ' · ' + String(pending.range && pending.range.end).slice(5));
  const built = buildBody(kind, pending, mode, o.adjusted, direction, title);
  const adjustedCount = Object.keys(o.adjusted || {}).length + Object.keys(pending.appliedMembers || {}).length;
  const template = !hasItems ? 'green' : (adjustedCount ? 'blue' : 'orange');

  if (mode === 'callback') {
    // 卡名在 header（有底色条，与 SKU 卡同款样式）：header.title 只吃 plain_text（白字），
    // 所以方向色用底色表达 —— 低效 green、高效 red（定稿）；想统一切回 SKU 的橙色设 CARD_HEADER_COLOR=orange。
    const headerColor = process.env.CARD_HEADER_COLOR || TITLE_COLOR[direction === 'up' ? 'up' : 'down'];
    return {
      card: {
        schema: '2.0',
        config: { update_multi: true, wide_screen_mode: true },
        header: { title: { tag: 'plain_text', content: title }, template: headerColor },
        body: { elements: built.elements }
      },
      stats: built.stats
    };
  }
  return {
    card: {
      config: { wide_screen_mode: true },
      header: { title: { tag: 'plain_text', content: title }, template: template },
      elements: built.elements
    },
    stats: built.stats
  };
}

module.exports = { buildAdjustCard, kwBlocks, dmpBlocks, buildBody, div2, hr2, sectionTitle, money, roi, pt, pc, memberKey, planVals, allMembers, topMembers, writableMember, TOPN, APPROVE_BASE };
