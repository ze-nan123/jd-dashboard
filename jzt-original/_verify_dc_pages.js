const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const PORT = 9344;
const candidates = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Users/Admin/AppData/Local/Google/Chrome/Application/chrome.exe',
];
const exe = candidates.find(p => fs.existsSync(p));
const child = spawn(exe, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check',
  '--remote-debugging-port='+PORT,'--user-data-dir='+path.join(os.tmpdir(),'jd_dc_verify_'+Date.now()),'about:blank'], {stdio:'ignore'});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws;
async function main(){
  let targets;
  for(let i=0;i<60;i++){ try{ targets=await (await fetch('http://127.0.0.1:'+PORT+'/json')).json(); break; }catch(e){ await sleep(200); } }
  const page=targets.find(t=>t.type==='page');
  ws=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej;});
  let id=0;const pend=new Map();const errors=[];
  ws.onmessage=ev=>{const m=JSON.parse(ev.data);
    if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id);return;}
    if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception&&m.params.exceptionDetails.exception.description||m.params.exceptionDetails.text);
    if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')errors.push(m.params.args.map(a=>a.description||a.value||'').join(' '));
  };
  const call=(method,params)=>new Promise(res=>{const n=++id;pend.set(n,res);ws.send(JSON.stringify({id:n,method,params:params||{}}));});
  await call('Runtime.enable');await call('Log.enable');await call('Page.enable');
  await call('Page.navigate',{url:'http://127.0.0.1:8765/'});
  for(let i=0;i<100;i++){const r=await call('Runtime.evaluate',{expression:'document.readyState',returnByValue:true});if(r.result&&r.result.result&&r.result.result.value==='complete')break;await sleep(300);}
  const pages=['dc-account','dc-effect','dc-order','dc-insight'];
  for(const p of pages){
    errors.length=0;
    const r=await call('Runtime.evaluate',{expression:`navigate('${p}'); 'ok'`,returnByValue:true});
    await sleep(1800);
    const o=await call('Runtime.evaluate',{expression:`JSON.stringify({text:document.getElementById('content').innerText.slice(0,260),failed:/页面渲染失败/.test(document.getElementById('content').innerText),tableRows:document.querySelectorAll('#content table tbody tr').length})`,returnByValue:true});
    console.log('PAGE='+p+' EVAL='+JSON.stringify(r.result&&r.result.result&&r.result.result.value)+' RESULT='+o.result.result.value);
    if(errors.length)console.log('  ERRORS='+JSON.stringify(errors.slice(0,4)));
  }
  // 账户报表各维度 tab 检查（不依赖真实数据，只看渲染是否报错）
  for(const d of ['account','plan','unit','creative','keyword','product','crowd','flow']){
    errors.length=0;
    await call('Runtime.evaluate',{expression:`navigate('dc-account'); dcSetDim('${d}'); 'ok'`,returnByValue:true});
    await sleep(350);
    const o=await call('Runtime.evaluate',{expression:`JSON.stringify({failed:/页面渲染失败/.test(document.getElementById('content').innerText),rows:document.querySelectorAll('#dcAccountTable tbody tr').length,len:document.getElementById('content').innerText.length})`,returnByValue:true});
    console.log('DIM='+d+' '+o.result.result.value+(errors.length?' ERRORS='+JSON.stringify(errors.slice(0,2)):''));
  }
  ws.close();
}
main().catch(e=>{console.error('ERR',e);process.exitCode=1;}).finally(async()=>{try{child.kill();}catch(e){}await sleep(300);process.exit(process.exitCode||0);});
