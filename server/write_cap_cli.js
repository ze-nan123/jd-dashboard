'use strict';
/**
 * 批 4：写回能力开关（L2）命令行。
 *
 * 默认全关。只有显式执行本命令并加 --confirm，才会把某一项能力置为 true。
 * L1 全局开关 JZT_WRITE_ENABLED 仍需在启动服务的环境变量里单独打开。
 *
 * 用法：
 *   npm run write:cap -- --list
 *   npm run write:cap -- --capability=keyword --enable --confirm
 *   npm run write:cap -- --capability=keyword --disable
 */

const { loadConfig } = require('./config');
const store = require('./store');

function parseArgs(argv) {
  const out = { list: false, capability: '', enable: false, disable: false, confirm: false, note: '' };
  for (const a of argv || []) {
    if (a === '--list') out.list = true;
    else if (a === '--enable') out.enable = true;
    else if (a === '--disable') out.disable = true;
    else if (a === '--confirm') out.confirm = true;
    else if (a.startsWith('--capability=')) out.capability = a.slice(13);
    else if (a.startsWith('--note=')) out.note = a.slice(7);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig({});
  const db = store.openWritableDb(process.env.JZT_DB_PATH || cfg.dbPath);
  try {
    if (args.list || (!args.capability && !args.enable && !args.disable)) {
      const caps = store.getWriteCapabilities(db, cfg.accountKey);
      console.log('[write-cap] account=' + cfg.accountKey + ' L1(JZT_WRITE_ENABLED)=' + (process.env.JZT_WRITE_ENABLED || '0'));
      for (const key of store.WRITE_CAPABILITIES) {
        const c = caps[key];
        console.log('[write-cap]   ' + key + ' = ' + (c.enabled ? 'true' : 'false') + (c.note ? '  # ' + c.note : ''));
      }
      return;
    }
    if (!store.WRITE_CAPABILITIES.includes(args.capability)) {
      throw new Error('--capability 必须是 ' + store.WRITE_CAPABILITIES.join(' / '));
    }
    if (args.enable && args.disable) throw new Error('--enable 与 --disable 不能同时使用');
    if (!args.enable && !args.disable) throw new Error('需要 --enable 或 --disable');
    if (args.enable && !args.confirm) {
      throw new Error('开启写回能力风险较高，请同时加 --confirm 明确确认');
    }
    const enabled = !!args.enable;
    const row = store.setWriteCapability(db, cfg.accountKey, args.capability, enabled, args.note || null);
    console.log('[write-cap] ' + args.capability + ' -> ' + (row.enabled ? 'true' : 'false') +
      '（L1=' + (process.env.JZT_WRITE_ENABLED || '0') + '，真实写回仍需预演 token）');
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[write-cap] 失败：' + (err && err.message ? err.message : err));
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, main };
