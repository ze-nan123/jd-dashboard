#!/usr/bin/env bash
# ============================================================
# cloud_setup_all.sh —— 云端一键部署（五个飞书填表任务）
# 目标环境：常开的 Linux 云主机 / NAS Docker（Ubuntu/Debian，Node.js 20+）
#
# 五个任务（crontab 北京时间）：
#   09:00  同比表填写       run_daily_feishu_fill.js
#   10:30  自营日报填写     run_daily_report.js zy
#   11:30  POP 日报填写     run_daily_report.js pop
#   每月1日 12:00  POP 月度回刷   run_monthly_rerun.js pop
#   每月1日 17:00  自营月度回刷   run_monthly_rerun.js zy
#
# 前提：已把本项目目录（含 api_config.json、所有 *.js、两份日报汇总 md、
#       wps_airscript_sync*.js）复制到云主机同一目录，并设置 Asia/Shanghai 时区。
# 一次性授权：lark-cli device flow（沿用你的飞书用户身份，bot 身份缺 scope 不可用）。
# ============================================================
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
echo "[cloud-all] 项目目录: $DIR"

# ---- 1. 检查 Node ----
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: 未找到 node，请先安装 Node.js 20+（如 nvm install 20）" >&2
  exit 1
fi
echo "[cloud-all] node $(node --version)"

# ---- 2. 安装 lark-cli（写飞书表统一走它）----
if command -v lark-cli >/dev/null 2>&1; then
  CLI="$(command -v lark-cli)"
else
  echo "[cloud-all] 安装 lark-cli ..."
  npm install -g @larksuite/cli@1.0.100
  CLI="$(command -v lark-cli)"
fi
echo "[cloud-all] lark-cli = $CLI"

# ---- 3. 一次性 device flow 授权（仅需首次；后续 token 由 CLI 维护）----
echo "[cloud-all] 飞书授权（device flow，按提示打开链接用你的飞书账号授权）"
echo "  说明：bot 应用缺 sheets:spreadsheet:read scope，必须用你的用户身份。"
"$CLI" auth login
echo "[cloud-all] 验证身份："
"$CLI" whoami

# ---- 4. 验证表格读取权限（同比表 + 日报在线表各探测一格）----
echo "[cloud-all] 验证飞书表格读取权限..."
"$CLI" sheets +csv-get --url "https://my.feishu.cn/sheets/PczAsXjomh98n6thYKac30r5n7f" \
  --sheet-id 13fba4 --range "A348:A348" --as user --format json >/dev/null && echo "  同比表 OK" || echo "  ⚠️ 同比表读取失败（检查授权/链接）"
"$CLI" sheets +csv-get --url "https://my.feishu.cn/wiki/Rnhgwf9ajighk3k6BC9c0fUYnte" \
  --sheet-id 0HuCQJ --range "D1147:D1147" --as user --format json >/dev/null && echo "  日报在线表 OK" || echo "  ⚠️ 日报在线表读取失败（检查授权/链接）"

# ---- 5. 生成运行环境变量文件 ----
cat > "$DIR/cloud_env.sh" <<EOF
export CLOUD=1
export PATH="/usr/bin:/usr/local/bin:\$PATH"
export LARK_CLI="$CLI"
export TZ=Asia/Shanghai
EOF
chmod 644 "$DIR/cloud_env.sh"
echo "[cloud-all] 已生成 cloud_env.sh"

# ---- 6. 装 crontab（五个任务，北京时间）----
if ! command -v crontab >/dev/null 2>&1; then
  echo "ERROR: 未找到 crontab，请先安装 cron" >&2
  exit 1
fi
crontab -l > "$DIR/_crontab.bak" 2>/dev/null || true
(crontab -l 2>/dev/null || true) | grep -vE 'run_daily_feishu_fill|run_daily_report|run_monthly_rerun' > "$DIR/_crontab.new" || true
cat >> "$DIR/_crontab.new" <<EOF
# ===== 京东飞书填表五任务（cloud_setup_all.sh 生成）=====
CRON_TZ=Asia/Shanghai
0 9 * * *  cd "$DIR" && . ./cloud_env.sh && node run_daily_feishu_fill.js >> _cloud_fill.log 2>&1
30 10 * * * cd "$DIR" && . ./cloud_env.sh && node run_daily_report.js zy >> _cloud_report.log 2>&1
30 11 * * * cd "$DIR" && . ./cloud_env.sh && node run_daily_report.js pop >> _cloud_report.log 2>&1
0 12 1 * * cd "$DIR" && . ./cloud_env.sh && node run_monthly_rerun.js pop >> _cloud_monthly.log 2>&1
0 17 1 * * cd "$DIR" && . ./cloud_env.sh && node run_monthly_rerun.js zy >> _cloud_monthly.log 2>&1
EOF
crontab "$DIR/_crontab.new"
echo "[cloud-all] crontab 已安装："
crontab -l | grep -E 'run_daily|run_monthly' || true

# ---- 7. 提示验证 ----
echo
echo "==================== 完成 ===================="
echo "时区确认：sudo timedatectl set-timezone Asia/Shanghai"
echo "手动验证（不写表）："
echo "  cd $DIR && . ./cloud_env.sh"
echo "  node run_daily_feishu_fill.js --check   # 同比表取数"
echo "  node run_daily_report.js pop --dry-run  # 日报（注意幂等，需未处理日期）"
echo "  node run_monthly_rerun.js zy 2026-11 --dry-run  # 月度回刷"
echo "实时日志：tail -f $DIR/_cloud_fill.log $DIR/_cloud_report.log $DIR/_cloud_monthly.log"
echo
echo "⚠️  上线前必做：停用本机两条日报 WorkBuddy 自动化 + 三条 Windows 计划任务，避免双写。"
echo "⚠️  京小通 token 需人工续期（约7天）；失效时全站智能推广留空属正常，不阻断其他渠道。"
