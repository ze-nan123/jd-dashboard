'use strict';
/**
 * cpolar 隧道包装器（供 tunnel-cpolar.bat 调用）。
 *
 * 作用：
 * - 以 `cpolar http [options] <port>` 前台启动隧道；
 * - 原样转发 cpolar 输出；
 * - 从 Forwarding / Tunnel established / PublicUrl 等输出里识别公网地址并高亮打印；
 * - Ctrl+C 时结束子进程。
 *
 * 只使用 Node 内置模块，不依赖第三方包。
 */

const { spawn } = require('child_process');

function parseArgs(argv) {
  const opts = { exe: 'cpolar', port: 8787, subdomain: '', hostname: '', region: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--exe') opts.exe = argv[++i] || opts.exe;
    else if (a === '--port') opts.port = Number(argv[++i]) || opts.port;
    else if (a === '--subdomain') opts.subdomain = argv[++i] || '';
    else if (a === '--hostname') opts.hostname = argv[++i] || '';
    else if (a === '--region') opts.region = argv[++i] || '';
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const args = ['http'];
if (opts.hostname) args.push('-hostname=' + opts.hostname);
else if (opts.subdomain) args.push('-subdomain=' + opts.subdomain);
if (opts.region) args.push('-region=' + opts.region);
args.push(String(opts.port));

console.log('[..] 启动 cpolar：' + opts.exe + ' ' + args.join(' '));
console.log('[..] 保持本窗口打开；按 Ctrl+C 关闭隧道。');

const child = spawn(opts.exe, args, { stdio: ['inherit', 'pipe', 'pipe'], windowsHide: false });
const found = new Set();
let scanBuf = '';

function scan(text) {
  scanBuf = (scanBuf + text).slice(-4000);
  const patterns = [
    /(?:Forwarding|Tunnel established at|PublicUrl)[^\n\r]{0,160}?(https?:\/\/[^\s"'<>]+)/gi,
    /"(?:PublicUrl|Url)"\s*:\s*"(https?:\/\/[^"]+)"/gi
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(scanBuf))) {
      const url = m[1].replace(/[),.;]+$/, '');
      if (found.has(url)) continue;
      found.add(url);
      console.log('');
      console.log('============================================');
      console.log('  cpolar 公网地址：' + url);
      console.log('============================================');
      console.log('');
    }
  }
}

function pipe(stream, out) {
  stream.on('data', d => {
    const s = d.toString();
    out.write(s);
    scan(s);
  });
}
pipe(child.stdout, process.stdout);
pipe(child.stderr, process.stderr);

child.on('error', err => {
  console.error('[错误] 无法启动 cpolar：' + err.message);
  process.exit(1);
});
child.on('exit', code => {
  console.log('\ncpolar 已退出（code=' + (code == null ? 0 : code) + '）。');
  process.exit(code == null ? 0 : code);
});

setTimeout(() => {
  if (!found.size) {
    console.log('\n[提示] 暂未自动识别公网地址，请查看上方 cpolar 输出，或打开 https://dashboard.cpolar.com/status');
  }
}, 20000).unref();

['SIGINT', 'SIGTERM'].forEach(sig => {
  process.on(sig, () => {
    try { child.kill(sig); } catch (e) { /* ignore */ }
  });
});
