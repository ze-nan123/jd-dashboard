const { spawn } = require('child_process');

const child = spawn('node', ['jd_mcp_server.js'], { cwd: 'f:/京东自动化', stdio: ['pipe', 'pipe', 'pipe'] });

let out = '';
child.stdout.on('data', (d) => { out += d.toString(); });
child.stderr.on('data', (d) => { console.log('[stderr]', d.toString()); });

function send(obj) { child.stdin.write(JSON.stringify(obj) + '\n'); }

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'jd_token_info', arguments: {} } });

setTimeout(() => {
  child.stdin.end();
  const lines = out.trim().split('\n').filter(Boolean);
  console.log('收到 ' + lines.length + ' 行响应');
  for (const l of lines) {
    const m = JSON.parse(l);
    if (m.id === 2) {
      console.log('tools/list 工具数 =', m.result.tools.length, '→', m.result.tools.map(t => t.name).join(', '));
    } else if (m.id === 3) {
      console.log('jd_token_info 响应 =', JSON.stringify(m.result));
    } else if (m.id === 1) {
      console.log('initialize 服务名 =', m.result.serverInfo.name);
    }
  }
  child.kill();
}, 1500);