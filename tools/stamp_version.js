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
const FEATURE = 'v1.7.2 常驻更新器：updater.ps1 按 feed manifest 自动检查/下载/sha256 校验/备份 data/停本目录进程/覆盖/重启/校验 API，失败重试 3 次并留现场；install-updater.ps1 注册当前用户计划任务 JztUpdater（登录+每30分钟）；新增 更新器.exe；启动时触发一次检查；应用内检查更新改为只读 updater 状态';
if (!features.some(f => f.indexOf('v1.7.2') === 0)) features.push(FEATURE);
const FEATURE_173 = 'v1.7.3 更新器安装修正：GitHub 模式不再误报 feedUrl 为空；安装完成提示与桌面说明改为 GitHub/feed 双模式；公开仓库默认匿名（token 留空不发送 Authorization），私有仓库填 token';
if (!features.some(f => f.indexOf('v1.7.3') === 0)) features.push(FEATURE_173);
const FEATURE_174 = 'v1.7.4 一键修复：修复看板.bat/repair.ps1 诊断 8787 监听进程、所有安装目录与版本、update.log/update.json，停止旧进程后应用修复包、修正 installDir 并校验 /api/version；updater 修正 installDir 与实际安装目录不一致';
if (!features.some(f => f.indexOf('v1.7.4') === 0)) features.push(FEATURE_174);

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
