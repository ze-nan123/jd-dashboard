/**
 * _jxt_health.js —— 京小通 token 健康检查（主动失效预警）
 *
 * 为什么需要：2026-09 那次 token 于 09-17 15:07 后失效，但直到 09-24 的日报才被发现，
 *   中间 6 天「全站智能推广」列静默空转。本脚本把「发现失效」提前到每次跑日报之前。
 *
 * 用法：
 *   node _jxt_health.js              # 探活 + 多点一致性 + 寿命预警（默认，约 1~3s）
 *   node _jxt_health.js --offline    # 只做本地检查（真源 + 注入链路 + 全工作区泄漏），不发网络
 *   node _jxt_health.js --quiet      # 只输出一行结论（供 wps_live_run.js 之类调用）
 *   node _jxt_health.js --purge      # 把高危泄漏文件（含 _wps_batch_fill/ 待上云的批次产物）的 token 置空占位
 *
 * 退出码：0=健康  3=已失效  4=三处不一致  5=未配置  2=用法错误
 *
 * 失效指纹（实测）：HTTP 200 + code:-6002「获取账户信息失败，请您重新提供Skill账户登录信息」+ 秒回(<1s)
 */
'use strict';

const fs = require('fs');
const lib = require('./_jxt_token_lib');

const argv = process.argv.slice(2);
const OFFLINE = argv.includes('--offline');
const QUIET = argv.includes('--quiet');
const PURGE = argv.includes('--purge');

const WARN_DAYS = 7;    // ≥7 天：建议尽快重授权
const DANGER_DAYS = 10; // ≥10 天：已接近实测寿命，务必立刻重授权

// 不用 process.exit()：探活后仍有 undici 长连接在收尾，硬退会触发 Windows libuv 断言(UV_HANDLE_CLOSING)。
// 改为设置 exitCode 后正常返回，让事件循环自然排空。
function finish(code) { process.exitCode = code; }

(async () => {
  const cur = lib.getJxt();

  if (lib.isPlaceholderToken(cur.token)) {
    console.log('❌ 京小通 token 未配置');
    console.log('   → 执行：node _jxt_auth.js <session_token>');
    console.log('   → 拿 token：登录 https://jzt.jd.com/ 后打开 ' + lib.REAUTH_URL);
    finish(5); return;
  }

  // ---- 本地检查：注入链路（真源 → 运行时注入）+ 凭证泄漏体检 ----
  const cfgTok = (JSON.parse(fs.readFileSync(lib.CONFIG_PATH, 'utf8')).jxt || {}).token || '';
  const inj = lib.verifyInjectable(cur.token);
  let leaked = lib.findLeakedTokens(cur.token);
  let leakHigh = leaked.filter(x => x.risk === 'high');
  let drift = (cfgTok !== cur.token) || !inj.ok || leakHigh.length > 0;
  const age = lib.ageDays();

  if (!QUIET) {
    console.log('=== 京小通 token 健康检查 ===');
    console.log('真源 api_config.json:jxt.token → …' + cur.token.slice(-6) + '（' + cur.token.length + ' 位，发放于 ' + (cur.issuedAt || '未记录') + '）');
    console.log('账号 pin：' + (cur.pin || '(未记录)') + '   已使用：' + (age === null ? '未知' : age + ' 天'));
    console.log('注入链路：' + (inj.ok ? '✅ 产物标记块就位，_jxt_prefetch.js 运行时可取到 token' : '❌ ' + inj.reason));
    if (!leaked.length) {
      console.log('凭证泄漏：✅ 全工作区无真 token 残留（脚本内为空占位，AirScript 不外发京小通请求）');
    } else {
      const hi = leaked.filter(x => x.risk === 'high');
      const lo = leaked.filter(x => x.risk === 'low');
      console.log('凭证泄漏：⚠️ 共 ' + leaked.length + ' 处真 token 残留');
      if (hi.length) {
        console.log('   🔴 高危 ' + hi.length + ' 处（会被实际使用 / 可能被粘贴到 WPS 云端）：');
        hi.slice(0, 8).forEach(x => console.log('        ' + x.file));
        if (hi.length > 8) console.log('        …另有 ' + (hi.length - 8) + ' 处');
      }
      if (lo.length) {
        console.log('   🟡 低危 ' + lo.length + ' 处（本地历史备份，可接受）：' + lo.slice(0, 4).map(x => x.file).join('、') + (lo.length > 4 ? ' 等' : ''));
      }
      if (hi.length) console.log('   → 清理：node _jxt_health.js --purge（把高危文件 token 置空占位，不扩散凭证副本）');
    }
    if (drift) {
      console.log('   → 历史坑：token 曾硬编码在三处，漏改一处会「server.js 用新 token、本地预取用旧 token」；');
      console.log('   → 修复一条命令：node _jxt_auth.js <session_token>（写唯一真源 + 重建产物 + 清空脚本内 token）');
    }
  }

  // ---- 高危泄漏清理（--purge）----
  if (PURGE) {
    const p = lib.purgeLeakedTokens(cur.token);
    if (!QUIET) {
      if (p.cleaned.length) {
        console.log('🧹 已清理高危泄漏 ' + p.cleaned.length + ' 个文件：');
        p.cleaned.forEach(f => console.log('     ' + f));
      } else {
        console.log('🧹 无高危泄漏需清理');
      }
      if (p.skipped.length) console.log('   ⚠️ 跳过 ' + p.skipped.length + ' 个：' + p.skipped.join('、'));
    }
    // 清理后重算，让后续结论反映真实终态
    leaked = lib.findLeakedTokens(cur.token);
    leakHigh = leaked.filter(x => x.risk === 'high');
    drift = (cfgTok !== cur.token) || !inj.ok || leakHigh.length > 0;
  }

  // ---- 寿命预警 ----
  let lifeWarn = '';
  const life = lib.estimateLifeDays();
  if (age !== null) {
    if (age >= DANGER_DAYS) lifeWarn = '🔴 已使用 ' + age + ' 天（实测寿命上限约 ' + (life ? life.days + ' 天' : '~16 天') + '）→ 随时可能失效，请立刻重授权';
    else if (age >= WARN_DAYS) lifeWarn = '🟡 已使用 ' + age + ' 天（实测寿命上限约 ' + (life ? life.days + ' 天' : '~16 天') + '）→ 建议 3 天内重授权';
  }
  if (lifeWarn && !QUIET) console.log('寿命评估：' + lifeWarn);

  if (OFFLINE) {
    if (!QUIET) console.log('\n（--offline：已跳过网络探活）');
    const rc = drift ? 4 : 0;
    const why = [];
    if (cfgTok !== cur.token) why.push('真源不一致');
    if (!inj.ok) why.push('注入链路异常');
    if (leakHigh.length) why.push('高危凭证泄漏 ' + leakHigh.length + ' 处');
    console.log((QUIET ? '' : '结论：') + (drift ? '⚠️ ' + why.join(' / ') : '✅ 本地检查通过') + (lifeWarn ? ' | ' + lifeWarn : ''));
    finish(rc); return;
  }

  // ---- 网络探活 ----
  process.stdout.write(QUIET ? '' : '\n⏳ 探活中… ');
  const r = await lib.probe(cur.token, '你好');
  if (!QUIET) console.log((r.alive ? '✅ 存活' : (r.expired ? '❌ 已失效' : '⚠️ 未判定')) + ' | code=' + r.code + ' HTTP=' + r.http + ' ' + r.ms + 'ms');

  if (r.alive) {
    if (!QUIET) {
      console.log('   返回片段：' + (r.answer ? r.answer.replace(/\s+/g, ' ').slice(0, 100) : '(空)'));
      console.log('\n✅ 京小通链路正常，可安全运行 node _jxt_prefetch.js / node wps_live_run.js');
      if (lifeWarn) console.log('   提醒：' + lifeWarn);
    }
    console.log((QUIET ? '' : '结论：') + '✅ 健康（已用 ' + (age === null ? '?' : age) + ' 天' + (lifeWarn ? ' | ' + lifeWarn : '') + '）');
    finish(drift ? 4 : 0); return;
  }

  // ---- 失效 ----
  if (r.expired) {
    // 记账（同一 token 只记一次 expired，避免刷屏污染寿命统计）
    const led = lib.readLedger();
    const last = led[led.length - 1] || {};
    const tail = cur.token.slice(-6);
    if (!(last.event === 'expired' && last.tokenTail === tail)) {
      lib.appendLedger({ event: 'expired', tokenTail: tail, issuedAt: cur.issuedAt, code: r.code, ms: r.ms });
    }
    console.log('❌ 京小通 token 已失效（code=-6002，服务端不认此 token）' + (QUIET ? '｜已用 ' + (age === null ? '未知' : age + ' 天') + '｜修复：node _jxt_auth.js <session_token>' : ''));
    if (!QUIET) {
      console.log('   已用 ' + (age === null ? '未知' : age + ' 天') + '，token 尾号 …' + tail + '，发放于 ' + (cur.issuedAt || '未记录'));
      console.log('\n修复（约 1 分钟）：');
      console.log('   1. 登录京准通：https://jzt.jd.com/');
      console.log('   2. 打开授权链接：' + lib.REAUTH_URL);
      console.log('   3. 复制页面显示的 session_token，执行：node _jxt_auth.js <session_token>');
      console.log('   4. 补取缺口：node _jxt_prefetch.js <日期> …（可一次传多个日期）');
      console.log('   想免去第 1~3 步的人工 → node _jxt_reauth_browser.js（常驻浏览器 profile 自动续）');
    }
    finish(3); return;
  }

  console.log('⚠️ 探活未判定：code=' + r.code + ' HTTP=' + r.http + ' ms=' + r.ms + ' msg=' + String(r.msg).slice(0, 100));
  if (!QUIET) console.log('   （非 -6002，通常不是 token 失效；重跑一次即可。若持续异常再核对网关/网络）');
  finish(drift ? 4 : 0); return;
})().catch(e => {
  console.error('❌ 健康检查异常：' + ((e && e.stack) || e));
  process.exitCode = 1;
});
