const c = require('./jzt_core.js');
const crypto = require('crypto');
const cases = ['', 'hello', 'abc', '京准通automation测试123'];
let ok = true;
for (const s of cases) {
  const a = c.md5(s).toUpperCase();
  const b = crypto.createHash('md5').update(s, 'utf8').digest('hex').toUpperCase();
  if (a !== b) { ok = false; console.log('MISMATCH', JSON.stringify(s), a, b); }
}
console.log(ok ? 'MD5 全部与 Node crypto 一致' : '存在不一致');
console.log('josSign demo =', c.josSign({ method: 'x', b: '2', a: '1' }, 'secret'));
console.log('resolveBusinessType(tuijian) =', c.resolveBusinessType('tuijian'));
console.log('reportBase =', JSON.stringify(c.reportBase('2026-08-27', 'tuijian', { pageSize: 1000 })));
console.log('extractMetrics(datas) =', JSON.stringify(c.extractMetrics({ datas: [{ cost: '1.5', impression: 10, clicks: '2', cartCnt: 3, orders: 4, gmv: 5.5 }] })));
console.log('pctDelta =', c.pctDelta(120, 100), c.pctDelta(0, 0), c.pctDelta(10, 0));