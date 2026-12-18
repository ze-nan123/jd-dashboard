/**
 * 对比 8/22 / 8/21 / 8/20 快车 campaign.query + searchWord.query 数据
 */
const fs = require("fs");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const path = require("path");
const os = require("os");

const src = fs.readFileSync(path.join(__dirname, "wps_airscript_sync.js"), "utf8");
const jdStart = src.indexOf("var JD = {");
const jdEnd = src.indexOf("};", jdStart) + 2;
const JD = eval("(" + src.slice(jdStart + 4, jdEnd) + ")");

const child = path.join(os.tmpdir(), "wps_http_child.js");
fs.writeFileSync(child,
  "const a=JSON.parse(process.argv[2]);" +
  "fetch(a.url,{method:a.method,headers:a.headers,body:a.body})" +
  ".then(r=>r.text()).then(t=>{process.stdout.write(t);})" +
  ".catch(e=>{process.stdout.write('{}');});"
);

function md5(s) { return crypto.createHash("md5").update(s, "utf8").digest("hex"); }
function ts() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace("T", " ");
}
function sign(p, s) {
  const k = Object.keys(p).filter(function (x) { return x !== "sign" && p[x] !== "" && p[x] != null; }).sort();
  let r = s;
  for (const x of k) r += x + p[x];
  r += s;
  return md5(r).toUpperCase();
}
function call(method, biz) {
  const r = { method: method, app_key: JD.appKey, access_token: JD.accessToken, timestamp: ts(), v: "2.0", format: "json", sign_method: "md5", "360buy_param_json": JSON.stringify(biz) };
  r.sign = sign(r, JD.appSecret);
  const body = Object.keys(r).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(r[k]); }).join("&");
  const out = spawnSync("node", [child, JSON.stringify({ url: JD.apiUrl, method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" }, body: body })], { timeout: 20000, maxBuffer: 1024 * 1024 * 20 }).stdout.toString() || "{}";
  let j;
  try { j = JSON.parse(out); } catch (e) { return { ok: false, err: e.message }; }
  const k = Object.keys(j.data || {}).find(function (x) { return x.endsWith("_responce"); });
  const inner = k ? j.data[k].returnType : null;
  const rows = (inner && inner.data && inner.data.datas) || [];
  return { ok: inner && (inner.code === "1" || inner.success), code: inner && inner.code, rows: rows };
}
const PAGE = 500;
async function fetchAll(method, params) {
  const all = []; let page = 1;
  while (true) {
    const r = call(method, Object.assign({}, params, { page: page, pageSize: PAGE }));
    all.push.apply(all, r.rows);
    if (!r.rows.length || r.rows.length < PAGE) break;
    page++; if (page > 20) break;
  }
  return all;
}
(async () => {
  for (const day of ["2026-08-22","2026-08-21","2026-08-20"]) {
    console.log("
===== 日期 " + day + " =====");
    const c = await fetchAll("jingdong.ads.ibg.UniversalJosService.campaign.query",{startDay:day,endDay:day,businessType:2,clickOrOrderDay:0,clickOrOrderCaliber:1,orderStatusCategory:1,isDaily:false,giftFlag:0,granularity:0});
    console.log("campaign.query 快车 rows=" + c.length + (c.length ? " | first: cost=" + c[0].cost + " roi=" + c[0].totalOrderROI + " imp=" + c[0].impressions : ""));
    const s = await fetchAll("jingdong.ads.ibg.UniversalJosService.searchWord.query",{startDay:day,endDay:day,businessType:2,clickOrOrderDay:0,clickOrOrderCaliber:0});
    console.log("searchWord.query 快车 rows=" + s.length + (s.length ? " | first: w='" + s[0].searchTerm + "' cost=" + s[0].cost : ""));
  }
  console.log("
=== 完成 ===");
})();
