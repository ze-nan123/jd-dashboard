/**
 * _daily_alert.js —— TW-POP 日报 -70% 阈值告警触发（P1-7）
 *
 * 用法：node _daily_alert.js [日期]     （不带日期 = 服务端自动取最新 _write_ready_*.json）
 * 行为：POST 到本地 server /api/daily-alert → 有异常渠道则企微推送，无异常静默。
 * 依赖：server.js 运行中（:8765）+ wecom_config.json 已配置 enabled=true。
 * 被调：wps_live_run.js 尾部「直写就绪」流程（仅 review 非空时触发，不阻塞 dry-run）。
 */
'use strict';
const http = require('http');

const date = process.argv[2] || null;
const payload = JSON.stringify(date ? { date } : {});

const req = http.request({
  host: '127.0.0.1',
  port: 8765,
  path: '/api/daily-alert',
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
  timeout: 30000
}, (res) => {
  let buf = '';
  res.on('data', c => { buf += c; });
  res.on('end', () => {
    let j = null;
    try { j = JSON.parse(buf); } catch (e) { /* ignore */ }
    if (!j) { console.log('⚠️ 日报告警：服务端响应解析失败 ' + buf.slice(0, 200)); process.exit(1); }
    if (j.sent) console.log('📢 日报异常告警已推送（' + (j.date || '?') + '，' + (j.reviewCount || 0) + ' 个渠道待确认）');
    else console.log('🔇 日报告警：' + (j.message || '未推送') + (j.date ? '（' + j.date + '）' : ''));
    process.exit(j.sent ? 0 : 3);
  });
});
req.on('timeout', () => { console.log('⚠️ 日报告警：server :8765 超时（未推送）'); req.destroy(); process.exit(4); });
req.on('error', (e) => { console.log('⚠️ 日报告警：server :8765 不可达（' + e.message + '），未推送'); process.exit(5); });
req.end(payload);
