#!/usr/bin/env bash
# 云主机一次性安装脚本（Ubuntu/Debian，Node.js 20+）
# 前提：已把本项目目录（含 api_config.json、wps_airscript_sync*.js、
#       _feishu_daily_write.js、wps_live_run.js、run_daily_report.js、
#       TW-POP日报汇总.md、TW-自营日报汇总.md）复制到云主机同一目录。
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
echo "[cloud-setup] 项目目录: $DIR"

echo "[cloud-setup] 1/6 检查 Node"
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: 未找到 node，请先安装 Node.js 20+（例如 nvm install 20）" >&2
  exit 1
fi
node --version

echo "[cloud-setup] 2/6 安装 lark-cli"
if ! command -v lark-cli >/dev/null 2>&1; then
  npm install -g @larksuite/cli@1.0.100
fi
CLI="$(command -v lark-cli)"
echo "  lark-cli = $CLI"

echo "[cloud-setup] 3/6 一次性 device flow 登录（按提示打开链接用飞书授权）"
echo "  说明：沿用你现有的用户身份与权限，bot 身份当前缺 sheets:spreadsheet:read scope 不可用。"
"$CLI" auth login

echo "[cloud-setup] 4/6 验证身份与表格读取权限"
"$CLI" whoami
"$CLI" sheets +csv-get \
  --url "https://my.feishu.cn/wiki/Rnhgwf9ajighk3k6BC9c0fUYnte" \
  --sheet-id 0HuCQJ --range "D1147:D1147" --as user --format json

echo "[cloud-setup] 5/6 生成运行环境变量文件"
cat > "$DIR/cloud_env.sh" <<EOF
export CLOUD=1
export PATH="/usr/bin:/usr/local/bin:\$PATH"
export LARK_CLI="$CLI"
EOF
chmod 644 "$DIR/cloud_env.sh"

echo "[cloud-setup] 6/6 安装 crontab（每天 10:30 自营 / 11:30 POP，北京时间）"
if ! command -v crontab >/dev/null 2>&1; then
  echo "ERROR: 未找到 crontab，请安装 cron 后再运行本脚本" >&2
  exit 1
fi
crontab -l > "$DIR/_crontab.bak" 2>/dev/null || true
(crontab -l 2>/dev/null || true) | grep -v 'run_daily_report.js' > "$DIR/_crontab.new" || true
cat >> "$DIR/_crontab.new" <<EOF
30 11 * * * cd "$DIR" && . ./cloud_env.sh && node run_daily_report.js pop >> _cloud_report.log 2>&1
30 10 * * * cd "$DIR" && . ./cloud_env.sh && node run_daily_report.js zy >> _cloud_report.log 2>&1
EOF
crontab "$DIR/_crontab.new"
echo
echo "完成。请确认云主机时区：sudo timedatectl set-timezone Asia/Shanghai"
echo "手动验证：cd $DIR && . ./cloud_env.sh && node run_daily_report.js pop --dry-run"
echo "实时日志：tail -f $DIR/_cloud_report.log"
