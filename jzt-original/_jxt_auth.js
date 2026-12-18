/**
 * _jxt_auth.js —— 京小通「一键重新授权」：验证 → 写唯一真源 → 同步脚本 → 回读校验
 *
 * 用法：
 *   node _jxt_auth.js <session_token>                    # 校验并写入（推荐）
 *   node _jxt_auth.js <session_token> --pin <pin>        # 指定账号
 *   node _jxt_auth.js <session_token> --force            # 跳过预校验（探活失败也强写）
 *
 * 它替你做完以前要手工做的 4 件事（曾经漏做其中任一项就会「半死」）：
 *   1) 写入 api_config.json:jxt.token（从此这是**唯一真源**）
 *   2) 更新 wps_airscript_sync.src.js 的 __JXT_TOKEN_BEGIN__ 标记块（仅供人工查看）
 *   3) 运行 node build_airscript.js 重建 wps_airscript_sync.js 产物
 *   4) 回读三处 + 真实探活一次，确认端到端可用；并记入 token 寿命台账
 *
 * 拿 session_token 的路径（浏览器，人工一次）：
 *   1. 先登录京准通：https://jzt.jd.com/
 *   2. 打开授权链接（脚本会用最新 token 探活，失效时会打印该链接）：
 *      https://oauth.jd.com/oauth/authorize?response_type=code&client_id=4D7B0643B2B9F421C7C3CA70AE2E1C9D&redirect_uri=https%3A%2F%2Fadssvc.jd.com%2FskillAuth%2F%23%2FskillAuth
 *   3. 页面会显示 session_token，复制粘贴到本命令
 *   （想免去这步 → 用 node _jxt_reauth_browser.js，靠常驻浏览器 profile 自动续）
 */
'use strict';

const fs = require('fs');
const lib = require('./_jxt_token_lib');

function parseArgs(argv) {
  const out = { token: '', pin: '', force: false, noProbe: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pin') out.pin = argv[++i] || '';
    else if (a.startsWith('--pin=')) out.pin = a.slice(6);
    else if (a === '--force') out.force = true;
    else if (a === '--no-probe') out.noProbe = true;
    else if (!out.token) out.token = a.trim();
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

if (!args.token) {
  const cur = lib.getJxt();
  console.log('用法：node _jxt_auth.js <session_token> [--pin <pin>] [--force]\n');
  console.log('当前 token：' + (cur.token ? cur.token.slice(0, 8) + '…（' + cur.token.length + ' 位，发放于 ' + (cur.issuedAt || '未记录') + '）' : '(未配置)'));
  console.log('\n获取新 token（浏览器，人工一次）：');
  console.log('  1. 登录京准通：https://jzt.jd.com/');
  console.log('  2. 打开授权链接：' + lib.REAUTH_URL);
  console.log('  3. 复制页面显示的 session_token，执行：node _jxt_auth.js <session_token>');
  process.exit(2);
}

if (!/^[A-Za-z0-9_\-]{20,}$/.test(args.token)) {
  console.error('❌ token 格式可疑（应为 20 位以上字母数字/下划线，实测形如 32位hex + 4位后缀，共 36 位）');
  console.error('   收到长度 ' + args.token.length + '，请勿粘贴到含换行/空格的片段');
  process.exit(2);
}

(async () => {
  const prev = lib.getJxt();
  console.log('=== 京小通重新授权 ===');
  console.log('新 token：' + args.token.slice(0, 8) + '…（' + args.token.length + ' 位）');
  console.log('旧 token：' + (prev.token ? prev.token.slice(0, 8) + '…（发放于 ' + (prev.issuedAt || '未记录') + '）' : '(无)'));
  if (prev.token === args.token) console.log('ℹ️ 新旧 token 完全相同 —— 若京小通仍报 -6002，说明该 token 未被服务端接受，请重新走授权链接。');

  // 1) 预校验：先探活再落盘，避免把废 token 写进真源
  if (!args.noProbe) {
    process.stdout.write('\n⏳ 预校验探活（新 token）… ');
    const r = await lib.probe(args.token, '你好');
    const flag = r.alive ? '✅ 存活 (code=1)' : (r.expired ? '❌ 已失效 (code=-6002)' : '⚠️ 未判定 (code=' + r.code + ' / HTTP ' + r.http + ')');
    console.log(flag + ' | ' + r.ms + 'ms' + (r.msg ? ' | ' + String(r.msg).slice(0, 80) : ''));
    if (!r.alive && !args.force) {
      console.error('\n❌ 新 token 未通过探活，已中止写入（未改动任何文件）。');
      if (r.expired) {
        console.error('   -6002 = 服务端不认这个 token → 请重新走授权链接拿一个新的：');
        console.error('   ' + lib.REAUTH_URL);
      } else {
        console.error('   非 -6002 的异常（可能是网络/网关抖动），确认无误后可加 --force 强写。');
      }
      lib.appendLedger({ event: 'auth-rejected', tokenTail: args.token.slice(-6), code: r.code, msg: String(r.msg).slice(0, 120) });
      process.exitCode = 1;
      return;
    }
    if (!r.alive && args.force) console.log('   ⚠️ --force 已指定，继续写入。');
  } else {
    console.log('\nℹ️ --no-probe：跳过预校验。');
  }

  // 2) 写入唯一真源
  const w = lib.setJxtToken(args.token, args.pin, '由 _jxt_auth.js 写入');
  lib.appendLedger({ event: 'issued', tokenTail: args.token.slice(-6), issuedAt: w.issuedAt, previousTokenTail: prev.token ? prev.token.slice(-6) : '' });
  console.log('\n① 已写 api_config.json:jxt.token（唯一真源），发放时间=' + w.issuedAt);

  // 3) 脚本侧只保留空占位（token 不进脚本文件）+ 重建产物
  const s = lib.ensurePlaceholder();
  console.log('② 模板源标记块：' + (s.blockInSrc ? (s.srcBlanked ? '已就位并清空历史 token' : '已就位（不含真 token）') : '⚠️ 未找到标记块'));
  console.log('③ 重建产物 wps_airscript_sync.js：' + (s.built ? 'build_airscript.js 成功' : '⚠️ 构建未成功') + '，产物标记块 ' + (s.blockInOut ? '已就位' : '缺失'));

  // 4) 回读校验：真源值 + 注入链路 + 泄漏体检
  const cfgTok = (JSON.parse(fs.readFileSync(lib.CONFIG_PATH, 'utf8')).jxt || {}).token;
  const okCfg = cfgTok === args.token;
  const inj = lib.verifyInjectable(args.token);
  const leaked = lib.findLeakedTokens(args.token);
  console.log('\n④ 链路校验：');
  console.log('   真源 api_config.json:jxt.token  ' + (okCfg ? '✅ 已写入' : '❌ 未写入') + '  (…' + String(cfgTok || '').slice(-6) + ')');
  console.log('   运行时注入链路(_jxt_prefetch)   ' + (inj.ok ? '✅ 可注入，预取时可取到 token' : '❌ ' + inj.reason));
  const leakHi = leaked.filter(x => x.risk === 'high');
  const leakLo = leaked.filter(x => x.risk === 'low');
  if (!leaked.length) {
    console.log('   脚本侧凭证明文泄漏            ✅ 无（全工作区无真 token 残留，AirScript 不外发京小通请求）');
  } else {
    console.log('   脚本侧凭证明文泄漏            ⚠️ 共 ' + leaked.length + ' 处');
    if (leakHi.length) console.log('     🔴 高危 ' + leakHi.length + ' 处：' + leakHi.map(x => x.file).join('、'));
    if (leakLo.length) console.log('     🟡 低危 ' + leakLo.length + ' 处（本地备份，可接受）');
    if (leakHi.length) {
      const p = lib.purgeLeakedTokens(args.token);
      console.log('     → 已自动清理 ' + p.cleaned.length + ' 个高危文件（原文件备份为 _backup_purge_*）');
    }
  }

  const final = await lib.probe(args.token, '你好');
  console.log('\n⑤ 端到端探活：' + (final.alive ? '✅ code=1 可用' : '❌ code=' + final.code + ' ' + String(final.msg).slice(0, 80)) + '（' + final.ms + 'ms）');

  const life = lib.estimateLifeDays();
  console.log('\n📊 token 寿命台账：' + lib.LEDGER_FILE);
  console.log('   累计记录 ' + lib.readLedger().length + ' 条' + (life ? '；最近一次实测寿命 ≈ ' + life.days + ' 天（' + life.from + ' → ' + life.to + '）' : '；尚无完整失效样本（首次失效后自动产出）'));
  console.log('   → 建议重授权周期：每 7 天（最迟 10 天），或直接挂 node _jxt_health.js 定时预警。');

  console.log('\n下一步：');
  console.log('   node _jxt_health.js                                  # 复验状态');
  console.log('   node _jxt_prefetch.js ' + new Date(Date.now() - 86400000).toISOString().slice(0, 10) + '       # 补取缺口的注入表');
  console.log('   node wps_live_run.js                                 # 跑日报 dry-run');
  // 不用 process.exit()：探活后 undici 连接仍在收尾，硬退会触发 Windows libuv 断言
  process.exitCode = final.alive ? 0 : 1;
})().catch(e => {
  console.error('❌ 异常：' + ((e && e.stack) || e));
  process.exitCode = 1;
});
