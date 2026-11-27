# 08 · 部署（公网访问）

> 目标：不买云主机、不开路由器端口、不备案，让外网能访问这套服务。
> 形态：本机常驻 + Cloudflare Tunnel 出站打洞。
>
> 下文用 `<项目目录>` 指代你放代码的位置（例如 `D:\quanpan`），
> `<PanSou 目录>` 指代 PanSou 的安装位置（例如 `D:\pansou`），执行时按实际替换。

---

## 1. 为什么必须有「一台机器」

架构里有三件事无法交给静态托管或云函数：

| 约束 | 代码位置 | 说明 |
|---|---|---|
| 转存从自有夸克账号发起 | `src/server/lib/quark.mjs` `spawn` 本机 CLI | 授权 token 只在装机环境 |
| 长驻队列与定时任务 | `transfer.mjs` 串行队列；`index.mjs` 桶轮转 / 采样 / 回收巡检 | `setInterval` 活不过一次 FaaS 请求 |
| 持久状态 | `data/app.db`（13 表 + 部分唯一索引） | 无状态边缘跑不了 SQLite |

所以能省的是「租服务器」和「运维服务器」，省不掉「一台机器在跑」。

```
朋友浏览器 ──HTTPS──> Cloudflare 边缘 ──隧道──> cloudflared ──> 127.0.0.1:8788
                     (TLS/证书/DDoS)      (出站长连接)      node 单进程
                                                          ├ public/ 静态
                                                          ├ /api/* 业务
                                                          ├ data/app.db
                                                          ├ 夸克 CLI
                                                          └ PanSou :8888
```

隧道是**出站**连接：不需要公网 IP、不动路由器端口映射、不加防火墙规则。

---

## 2. 安全前置（已落地）

| 项 | 位置 | 说明 |
|---|---|---|
| 转发头只在显式开启时信任 | `http.mjs` `ipOf()` + `config.trustProxy` | 默认不读 XFF；开启后优先 `cf-connecting-ip`，XFF 取**最后一跳** |
| 后台 Cookie 可加 Secure | `http.mjs` `COOKIE_ATTRS` + `config.cookieSecure` | 走 HTTPS 时置 `COOKIE_SECURE=1` |
| 初始密码强制改密 | `lib/auth.mjs` `must_change` | 未改密前除「会话/改密/登出」外全部 401 |
| 回收权限 | `index.mjs` `/api/admin/cleanup/run` | 本机直连 / 登录会话 / Bearer 均可；`dry:false` 需 `confirm:"DELETE"` 且 `CLEANUP_ENABLED=1` |
| 凭据以文件为准 | `lib/auth.mjs` `loadCredentials()` | 后台改密写文件，env 只做首次播种，避免重启被覆盖回默认密码 |

### 为什么 `ipOf` 必须改

改动前取 XFF 第一跳，那是客户端自己填的。挂公网后任何人加
`X-Forwarded-For: 127.0.0.1` 就能：① 骗过 `isLocalIp()`；② 让限流 key 每次不同。
现在默认忽略转发头，只有 `TRUST_PROXY=1` 才读，且优先 CF 专有头。

---

## 3. 常驻与自启

### 3.1 脚本

| 文件 | 作用 |
|---|---|
| `scripts/start-backend.cmd` | 生产入口，设全部环境变量 |
| `scripts/run.cmd` | 崩溃 5 秒后自动拉起，日志写 `logs/server.log` |
| `scripts/backup.mjs` / `backup.cmd` | 每日 `VACUUM INTO` 热备，保留 7 份 |
| `scripts/install-autostart.cmd` | 注册两个计划任务（管理员运行） |

`start-backend.cmd` 的关键变量：

```bat
set "PORT=8788"
set "HOST=127.0.0.1"        rem 只监听本机，外面只有 cloudflared 能连
set "TRUST_PROXY=1"         rem 前面有 cloudflared，才信任转发头
set "COOKIE_SECURE=1"       rem 走 HTTPS，Cookie 带 Secure
set "QUARK_MIN_GAP_MS=5000" rem 公网流量大，给夸克风控留余量
set "CLEANUP_ENABLED=0"     rem 观察几天再开
```

### 3.2 注册开机自启

管理员 cmd：

```bat
<项目目录>\scripts\install-autostart.cmd
```

等价于：

```bat
schtasks /create /tn "QuanPan-Server" /tr "<项目目录>\scripts\start-backend.cmd" /sc onlogon /rl highest /f
schtasks /create /tn "QuanPan-Backup" /tr "<项目目录>\scripts\backup.cmd" /sc daily /st 04:00 /rl highest /f
```

> **用 `onlogon` 不用 `onstart`**：`quark.mjs:15` 用 `os.homedir()` 拼 CLI 路径。
> `onstart` + SYSTEM 账号下会变成 `systemprofile`，找不到 CLI、读不到授权，转存全废。
> 代价：重启后需有人登录一次桌面。要彻底免登录得用 `onstart /rp <密码>`
> 并把 `QUARK_CLI_PATH` 设成绝对路径。

### 3.3 关掉睡眠

```bat
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /change monitor-timeout-ac 15
```

### 3.4 PanSou 也常驻

`%TEMP%\pansou-src` 会被系统清理，挪到固定位置：

```bat
robocopy "%TEMP%\pansou-src" "<PanSou 目录>" /E /MOVE
```

`<PanSou 目录>\run.cmd`：

```bat
@echo off
cd /d "%~dp0"
:loop
pansou.exe >> "logs\pansou.log" 2>&1
timeout /t 10 /nobreak >nul
goto loop
```

```bat
schtasks /create /tn "QuanPan-PanSou" /tr "<PanSou 目录>\run.cmd" /sc onlogon /rl highest /f
```

PanSou 挂了不影响服务启动，只是搜索返回 `1001`、`/api/health` 里 `pansou.ok=false`。

---

## 4. Cloudflare Tunnel

### 4.1 准备域名

Cloudflare Registrar / Namecheap 买域名（年 40–80 元），NS 指到 Cloudflare。

### 4.2 安装

```bat
winget install --id Cloudflare.cloudflared
```

装完新开一个 cmd（PATH 才刷新）。

### 4.3 建隧道

```bat
cloudflared tunnel login
cloudflared tunnel create quanpan
cloudflared tunnel list
```

记下 UUID，凭据落在 `C:\Users\<你>\.cloudflared\<UUID>.json`。

```bat
cloudflared tunnel route dns quanpan pan.你的域名.com
```

### 4.4 配置

`C:\Users\<你>\.cloudflared\config.yml`：

```yaml
tunnel: <UUID>
credentials-file: C:\Users\<你>\.cloudflared\<UUID>.json
no-autoupdate: true
ingress:
  - hostname: pan.你的域名.com
    service: http://127.0.0.1:8788
  - service: http_status:404
```

### 4.5 先前台验证

```bat
cloudflared tunnel run quanpan
```

另开窗口：

```bat
curl https://pan.你的域名.com/api/health
```

通了再 `Ctrl+C`，装成服务：

```bat
cloudflared service install
sc query cloudflared
```

服务读不到 config 时（以 LocalSystem 运行），显式指定：

```bat
sc stop cloudflared
sc config cloudflared binPath= "\"C:\Program Files (x86)\cloudflared\cloudflared.exe\" --config \"C:\Users\<你>\.cloudflared\config.yml\" tunnel run" start= auto
sc start cloudflared
```

---

## 5. Cloudflare 侧加固

本站未加 Access（任何人拿到域名可访问），靠限流 + 密码。Dashboard → Security → WAF → Rate limiting rules：

| 路径 | 阈值 | 动作 |
|---|---|---|
| `/api/search` | 60 次 / 分钟 / IP | Block 60 秒 |
| `/api/resource/` | 20 次 / 分钟 / IP | Block 60 秒 |

`/api/admin/*` 代码内已有登录 5 次/分钟限流。

---

## 6. 管理后台

- 地址 `/admin.html`
- **初始账号 `admin` / 初始密码 `admin123`**
- 首次登录后**强制改密**：未改前除改密接口外全部 401，前端只显示改密卡片
- 改密约束：≥8 位、非纯数字、不能等于初始密码
- 改完写入 `secrets/admin.credentials`（`must_change: false`），并踢掉其它设备会话
- 想重置：把文件改成 `{"user":"admin","pass":"admin123","must_change":true}` 后重启

> `admin123` 是初始密码，不是长期密码。公网环境下请第一时间改掉。

---

## 7. 验收清单

| # | 检查 | 期望 |
|---|---|---|
| 1 | `node --test tests` | 36/36 |
| 2 | `node --check` 全量 | 无输出 |
| 3 | `curl http://127.0.0.1:8788/api/health` | `status ok`，pansou/quark 均 ok |
| 4 | `curl https://pan.域名/api/health` | 同上 |
| 5 | 伪造头：`curl -H "X-Forwarded-For: 127.0.0.1" -H "CF-Connecting-IP: 127.0.0.1" https://域名/api/admin/stats` | **401 请先登录** |
| 6 | 用 `admin123` 登录 | 返回 `must_change_password: true` |
| 7 | 未改密访问 `/api/admin/stats` | `4003 请先修改初始密码` |
| 8 | 改密后访问 | `code 0` |
| 9 | 远端执行回收 dry-run | 返回 sealed 桶清单 |
| 10 | 真删缺 confirm | `4001 真删需二次确认` |
| 11 | 浏览器搜「2024」 | 有结果，Tab 计数正常 |
| 12 | 点「获取」 | 进度条跟真实阶段走，出分享链接 + 二维码 |
| 13 | 手机 4G 打开 | 布局正常，弹层为底部抽屉 |
| 14 | 重启机器 + 登录桌面 | 服务与隧道自动起来 |
| 15 | `schtasks /query /tn "QuanPan-Server"` | Ready / Running |

第 5、7、10 条是本次安全改动的核心验证点。

---

## 8. 日常运维

```bat
:: 健康
curl -s http://127.0.0.1:8788/api/health

:: 日志尾部
powershell -c "Get-Content <项目目录>\logs\server.log -Tail 40"

:: 重启服务
schtasks /end /tn "QuanPan-Server" & schtasks /run /tn "QuanPan-Server"

:: 手动备份
<项目目录>\scripts\backup.cmd

:: 隧道状态
sc query cloudflared
```

---

## 9. 已知限制

| 限制 | 说明 |
|---|---|
| 单点 | 机器一关，搜索 / 队列 / 桶轮转全停；重启后卡在 `running` 的任务需人工置 `failed` |
| `onlogon` | 重启后需有人登录桌面 |
| 日志无切割 | `logs/server.log` 持续增长，量级几十 MB/月，按需手动清 |
| 国内速度 | Cloudflare 免费版走美西/新加坡，首屏 1–2s；更快只能上国内节点（需备案+服务器） |
| 风险未降低 | 转存再分发本身违反网盘协议，暴露公网后被扫概率上升 |

---

## 10. 成本

| 项 | 费用 |
|---|---|
| 域名 | 年 40–80 元 |
| Cloudflare Tunnel | 0 |
| Cloudflare WAF 限流 | 0（免费版 5 条规则够用） |
| 服务器 | 0（自有机器） |
| 电费 | 常开 30–80 元/月，取决于功耗 |
