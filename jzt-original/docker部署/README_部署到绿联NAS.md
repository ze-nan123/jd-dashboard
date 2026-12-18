# 京东自动化看板 · 部署到绿联（UGREEN）NAS

## 目标
把 `E:\京东自动化` 这套「京准通广告自动化看板」搬到你家的**绿联 NAS** 上，用 Docker 常驻运行，再在 NAS 里跑一个 **cpolar** 容器做内网穿透。

效果：
- **24/7 在线**，不再依赖 Windows 电脑开关机。
- 通过 cpolar 公网地址，手机/外地都能打开看板、做授权。
- 应用本身**不绑定任何域名**（OAuth 回调只在代码里写死京东自己的 `open-oauth.jd.com` 换 token 地址，「返回」按钮用的是相对路径 `/`），所以换域名零代码改动，只需要在京东开放平台后台把新域名加进回调白名单。

---

## 一、前置条件
1. **绿联 NAS 一台**，已联网。
   - x86 / amd64 机型（如 DX/HK 系列大部分）→ 直接用本包镜像。
   - **ARM 机型**（如部分低功耗款）→ 需把 `docker-compose.yml` 里 cpolar 镜像改成 arm64 版（见下方 FAQ）。
2. NAS 上装有 **Docker**（绿联云「应用中心 / 套件中心」搜 *Docker* 或 *Container Station* 安装并打开）。
3. 一个 **cpolar 账号**，并拿到 **Auth Token**（https://dashboard.cpolar.com/ → 左侧「验证」）。
   - 建议用和 Windows 端**同一个账号**，这样保留子域名/套餐通用。

---

## 二、本部署包文件清单
```
docker部署/
├── Dockerfile              # JD 应用镜像构建（node:20-alpine，仅依赖 xlsx）
├── docker-compose.yml      # 编排：app 容器 + cpolar 容器（共享网络）
├── cpolar.yml              # cpolar 穿透配置（jd 隧道 → 127.0.0.1:8765）★ 需填 authtoken
├── .dockerignore
├── server.js               # 后端（端口 8765）
├── index.html              # 前端单文件
├── package.json            # 仅一个运行时依赖 xlsx
└── data/                   # ★ 运行时数据卷挂载目录（需手动放入下列文件）
    ├── api_config.json     # 京东 AppKey/AppSecret/OAuth 凭证（必填，含密钥！）
    ├── 明细/               # 明细 CSV（明细报表功能用，可选但建议带）
    └── ai_audit_log.json   # 操作审计日志（可先放空文件 {}）
```

> `data/` 目录通过 compose 里的 `volumes` 挂载进容器，**更新镜像不会丢失数据**。

---

## 三、部署步骤

### 1. 把整个 `docker部署/` 传到 NAS
- 在 NAS 上开 **SMB / 文件服务 / WebDAV**，把 `docker部署/` 整个文件夹拷进去，建议路径：
  `/volume1/docker/jd-automation/`
- 或者用 SSH + `scp` 上传。

### 2. 填 cpolar 令牌
用文本编辑器打开 NAS 上的 `cpolar.yml`，把这一行：
```yaml
authtoken: 在此填入你的_cpolar_authtoken_（替换整行引号里的内容）
```
改成你真实的令牌，例如：
```yaml
authtoken: abcd1234efgh5678ijkl9012mnop3456
```

### 3. 准备 `data/` 数据
从 Windows 端复制以下文件到 NAS 的 `docker部署/data/`：
- `E:\京东自动化\api_config.json` → `data/api_config.json`（**最重要，含京东 API 凭证**）
- `E:\京东自动化\明细\` → `data/明细/`（整个目录）
- 新建一个空的 `data/ai_audit_log.json`，内容写 `{}`

### 4. 启动容器
SSH 登录 NAS，进入目录后执行：
```bash
cd /volume1/docker/jd-automation
docker compose up -d
```
首次会拉取镜像并构建，稍等 1–2 分钟。确认两个容器都起来了：
```bash
docker ps | grep -E "jd-automation|jd-cpolar"
```

### 5. 拿到 cpolar 公网地址
```bash
docker logs jd-cpolar
```
在日志里找 `TunnelName":"jd"` 那一行，后面的 `PublicUrl` 就是对外地址，形如：
```
https://xxxxxxxx.r10.cpolar.top
```
> **免费版注意**：每次容器/NAS 重启，子域名都会随机变。付费版可在 cpolar 控制台「保留子域名」固定下来。

### 6. 更新京东开放平台 OAuth 回调白名单 ★ 必须
京东要求授权回调地址必须在应用后台登记。把上一步拿到的 NAS 域名加进白名单：
- 登录京东开放平台（开发者中心 / 京准通开放平台）你的应用设置页
- 找到 **「授权回调地址 / Redirect URI」**，新增一条：
  `https://<你的NAS域名>.cpolar.top/auth/callback`
- 保存

> 应用代码无需改动——它只负责拿 `code` 去京东换 token，不关心自己跑在哪个域名下。

### 7. 验证
浏览器打开 `https://<你的NAS域名>.cpolar.top/`，应看到「京准通 - 京东数智营销服务品牌」看板首页。点「API 凭证配置 / 授权」走一遍 OAuth，确认能正常拿到 Token。

---

## 四、日常运维

| 操作 | 命令（在 `docker部署/` 目录执行） |
|------|-----------------------------------|
| 查看运行状态 | `docker ps \| grep jd` |
| 看 cpolar 公网地址 | `docker logs jd-cpolar` |
| 重启全部 | `docker compose restart` |
| 停止 | `docker compose down` |
| 升级应用代码 | 替换 `server.js` / `index.html` 后：`docker compose build && docker compose up -d` |
| 查看应用日志 | `docker logs jd-automation` |

**数据持久化**：`api_config.json`、`明细/`、`ai_audit_log.json` 都是挂载卷，重启/升级都不丢。

---

## 五、FAQ / 排错

**Q1. ARM 架构 NAS 拉不起 cpolar 镜像？**
`probezy/cpolar` 默认是 amd64。ARM 机型把 `docker-compose.yml` 里 cpolar 的 `image` 改成对应 arm64 镜像（如 `probezy/cpolar:arm64`，具体以 Docker Hub 该仓库的 tag 为准）。app 镜像 `node:20-alpine` 本身是多架构的，一般无需改。

**Q2. 端口冲突（8765 被占）？**
NAS 上若已有别的容器占用 8765：`docker compose down` 后改 `docker-compose.yml` 里 `ports` 的宿主机端口（如 `"8766:8765"`）；注意 cpolar 隧道 `addr` 仍是容器内的 `127.0.0.1:8765`，不用动。

**Q3. 免费版域名老变，授权白名单怎么搞？**
两个办法：① 升级 cpolar 付费版 → 控制台「保留子域名」固定一个域名，白名单只填一次；② 保持免费版，每次重启后从 `docker logs jd-cpolar` 取新域名，去京东后台更新白名单（麻烦但免费）。

**Q4. NAS 和 Windows 两套 cpolar 会冲突吗？**
不会。两者是各自独立的隧道，指向不同机器上的 8765。等你确认 NAS 版稳定后，可在 Windows 的 `C:\Users\一新——投流A\.cpolar\cpolar.yml` 里把 `jd` 隧道注释掉/删掉，只保留 NAS 那一条。

**Q5. 数据安全？**
- `api_config.json` 含京东 AppKey/AppSecret，务必只在你自己的 NAS 上存放，勿外泄、勿提交到公网仓库。
- cpolar 凭证在服务端（cpolar 账号），隧道地址只在你知晓的情况下可达；仅对可信场景开启穿透。

---

## 六、与 Windows 方案的对照
| 维度 | Windows 方案（现状） | NAS Docker 方案（本包） |
|------|---------------------|------------------------|
| 在线依赖 | 电脑开机 + 不睡眠 | NAS 常开即可 |
| 域名 | cpolar 免费随机子域 | 同上（付费可保留） |
| 应用来源 | `E:\京东自动化` 直接跑 | 容器内 `node:20-alpine` 跑同一份代码 |
| 凭证 | Windows 本地 `api_config.json` | 挂载卷 `data/api_config.json` |
| 维护 | 手动启 server.js / 计划任务 | `docker compose` 一条命令，断网自启 `restart: unless-stopped` |
