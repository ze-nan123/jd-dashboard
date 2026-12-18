'use strict';
/**
 * 打包前打版本戳：写 version.json 与 VERSION.txt。
 * 用法：node tools/stamp_version.js [版本号]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = process.argv[2] || pkg.version;

const now = new Date();
const local = new Date(now.getTime() + 8 * 3600 * 1000);
const buildTime = local.toISOString().slice(0, 19).replace('T', ' ') + ' +08:00';
const buildId = local.toISOString().slice(0, 10).replace(/-/g, '') + '-' + local.toISOString().slice(11, 16).replace(':', '');

let prev = {};
try { prev = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')); } catch (e) { prev = {}; }
const features = Array.isArray(prev.features) ? prev.features.slice() : [];
const FEATURE = 'v1.6.2 启动器与自动更新：8787 旧进程归属校验/结束失败给 PID+路径、启动后 /api/version 与 VERSION.txt 一致性自检；下载/桌面更新包自动应用（备份 data、保留 data、applied 留 5）、应用内检查更新（updateFeedUrl，无源不造假）；升级改为下载更新包→点图标两步';
if (!features.some(f => f.indexOf('v1.6.2') === 0)) features.push(FEATURE);

const info = {
  name: prev.name || 'jd-dashboard-portable-win64',
  version: 'v' + version,
  buildTime,
  buildId,
  features
};
fs.writeFileSync(path.join(ROOT, 'version.json'), JSON.stringify(info, null, 2) + '\n');

fs.writeFileSync(path.join(ROOT, 'VERSION.txt'), [
  '京东自动化看板 · 便携版',
  '版本号：' + info.version,
  '构建时间：' + buildTime,
  '构建序号：' + buildId,
  '包含批次：',
  ...features.map(f => '  - ' + f)
].join('\n') + '\n');

console.log(info.version + ' · ' + buildTime + ' · ' + buildId);
