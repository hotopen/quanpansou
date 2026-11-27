# 项目进度快照（上下文压缩用）

> 最后更新：2026-11-26 · P1–P4/P6 完成 + P5 二维码；P1.1 交互/自适应、P1.2 进度条已修复
> 新会话从这里恢复，不需要重读全部对话。

---

## 1. 项目是什么

复刻 `quanpan.xyz` 的前端，并自建后端链路：

```
搜索 → 聚合源(PanSou) → 自有夸克账号转存 → 生成自己的分享链接
     → 绑定推广位(口令/二维码) → 埋点 → 佣金
```

## 2. 已定决策（不要推翻）

| 项 | 决策 |
|---|---|
| 前端 | 原生 HTML + CSS + ES Module，零构建 |
| 后端 | Node 26，零依赖（`node:http` + `node:sqlite`） |
| 搜索源 | 自建 PanSou（本机 Windows 编译，:8888），先单频道 + 本地缓存 |
| 存储 | SQLite（WAL），单文件 |
| 转存 | 夸克官方 Skill CLI（`saveas` → `share`），资源级缓存复用 |
| 队列 | **单进程单并发**，任务间隔 3s（`QUARK_MIN_GAP_MS` 可调），失败退避 2/6/18s |
| 更容量 | **基准 10 TB**，桶 **2 小时**，保留 3 桶（峰值 6.25 TB），删除 12 次/天 |
| 展示期 | 「10 分钟」只是前端倒计时；真实有效期由容量回收决定 |
| 分享 | `--expired-type 1`（永久），`url_type=1`（无提取码） |
| 删除 | 官方 Skill 无删除 → 独立 Cookie 模块（白名单、失败即停） |
| 换号 | **仅手动切换**，系统只给建议 |
| 推广 | 分享链接即可结算；二维码用公开链接生成，**不需要 Cookie** |
| 数据源 | 暂不补 TG 频道，记为待办 |

## 3. 实测硬约束

| # | 事实 |
|---|---|
| C1 | PanSou 在本机可编译运行，`/api/health` 正常，单频道中文命中率低 |
| C2 | 夸克 CLI 28 个命令，**无删除能力** |
| C3 | `saveas` 返回 `save_as.save_as_top_fids[]`（32 位**短 FID**），可直接给 `share` |
| C4 | `share` 返回 `{pwd_id, share_url, url_type, expired_type}`，`url_type=1` 无 passcode |
| C5 | `expired-type 1` = 永久（2100-01-01） |
| C6 | `browse` 的 `result.data.file_list` **只有 5 条预览**；全量要 `--all --task-dir <dir>` 再读 `data.file_path` |
| C7 | `save_as.to_pdir_fid` = **桶目录短 FID**，可作删除时的 `parent_fid` |
| C8 | 根目录存在 `推广中转`，桶路径白名单可用 |
| C9 | 夸克 CLI 必须 `CLAUDECODE=1`，否则 `-104` |
| C10 | 账号：SVIP，26 TB（赠送空间），已用 2.69 TB，2026-12-02 到期（需续费） |
| C11 | 转存是秒传（实测 1.26 s / 133 MB） |
| C12 | 端到端 `saveas + share` = **11.1 s**；二次获取命中缓存 0 次 CLI 调用 |
| C13 | `browse` 不带 `--task-dir` 会在**当前工作目录**生成 `browse/*.jsonl`（已加入 .gitignore） |
| C14 | `share-detail --url` 客态可用（无需登录），适合做链接预检 |
| C15 | 错误码 `41006/41011/41012/41031` 均为链接失效类，**不可重试** |
| C16 | 上游数据质量差：15 条样本 7 条失效（47%） |

## 4. 已完成

### 设计文档 `docs/`
`README.md`、`01-design.md`、`02-data-model.md`、`03-api.md`、`04-quark-provider.md`、`05-transfer-cleanup.md`、`06-frontend-spec.md`、`07-roadmap.md`

### P1 前端（`public/`）
- `index.html` + `main.css` / `orbit.css` / `guide.css`
- `js/`: `app.js` `api.js` `mock-data.js` `render.js` `suggest.js` `modal.js` `icons.js` `util.js` `toast.js`
- 首页/加载/结果/弹层/响应式/微信引导全部可用
- 演示数据：340 条/词，13 类网盘，含广告/重复/失效样本
- 截图：`docs/screenshots/p1-*.png`
- 已验证：9 个模块语法通过；广告 2 / 重复 1 被正确过滤；资源全 200；无横向溢出

### P1.1 前端交互与 PC/移动端自适应修复（已完成 2026-11-26）

**用户反馈的 4 个问题 → 根因 → 修复**

| # | 现象 | 根因 | 修复 |
|---|---|---|---|
| 1 | 点搜索没反应，要连点几次 | `body:not(.page-searching) .home:has(.search-input:focus) .brand{height:320px}`：输入框一聚焦品牌区就长高（桌面 +13~20px、移动端最高 +90px）。按下按钮先失焦 → 布局回弹 → 抬起点不在按钮上，`click` 不成立 | 删除该规则；按钮 `pointerdown` 捕获指针 + `pointerup` 提交；400ms 内重复触发去重；空关键词给 Toast 提示 |
| 2 | 输入关键词回车后画面滑动 | 同上（失焦回弹）+ 提交后未复位滚动，软键盘收起时浏览器为聚焦元素滚动 | 提交前 `blur()` 收键盘 + `scrollTo(0,0)`；`history.scrollRestoration='manual'` |
| 3 | 点图标不回首页 | Logo 是 `<a href="./">` 整页重载，且 Chrome 会恢复旧滚动位置 → 落点在半页上，看起来「没回去」 | 改为原地 `goHome()`：切 `page-home`、清空结果、`replaceState` 摘掉 `?q=`（保留 mock 等调试参数）、滚到顶部 |
| 4 | 元素互相挤压 | ① `.brand` 只写了 `align-items:end` 没写 `align-content`，网格行被 `stretch` → 标语与卖点隔 130px；② 移动端状态徽标 `position:absolute` 压住信息行、方角溢出卡片圆角；③ 搜索框 35px 内缩 vs 卡片 15px，左右不齐 | ① `align-content:center` + 高度改 `clamp()`；② 移动端卡片改 grid，徽标进第 2 列；③ 统一 `--gutter` 变量 |

**顺带排查出的其它问题**

- 切 Tab 往返后检测结论退回「待检测」且被 `checkedIds` 拦住不再重检 → 结论写回 `state.data`，并按 rid 刷新当前面板 DOM
- 轨道上沿被搜索框裁切、图标被切一半 → 去掉 `top:-170` 位移，容器改为整环可见（桌面 392 / 移动 318）
- Tab 条溢出无提示 → `mask-image` 左右渐隐，只在 `scrollWidth > clientWidth` 时由 JS 加类
- 弹层头部随内容滚走、复用时停在上次滚动位置 → 头部 `position:sticky` + 打开时 `scrollTop=0`
- 结果页滚动后无法改词/回首页 → 顶栏吸附（Logo 40 + 搜索框一行）
- 移动端 i18n 细节：输入框保持 16px（避免 iOS 聚焦放大）、`touch-action:manipulation`（去 300ms 延迟/双击缩放）、`env(safe-area-inset-bottom)`（刘海屏安全区）、viewport 去掉 `user-scalable=no`
- 键盘可达性：卡片 `tabindex=0` + Enter/空格打开；Tab 条 `role=tablist/tab` + 左右方向键
- 桌面容器 720 → 900（≥1440 视口 1000），首页首屏垂直居中

**验证**：单测 36/36；交互回归 26 项全通过（含长按 130ms 单击即搜、聚焦零位移、回车 scrollY 0、Logo 140ms 原地回首页且无刷新、切 Tab 结论保留）；9 个断点（360/390/414/768/1024/1280/1440/1920/横屏）无横向溢出、无卡片遮挡。
截图：`docs/screenshots/p1-home-desktop.png` `p1-result-desktop.png` `p1-home-mobile.png` `p1-result-mobile.png`。

### P1.2 进度条跟真实阶段（已完成 2026-11-26）

**问题**：用户反馈「资源还没到呢，进度条先跑完了」。

**根因**：`modal.js` 用 `setInterval(1200ms)` 每格硬推一个阶段，进度按 `8 + step*30` 算 —— 2.4s 就到 88% 并把第三格标成「正在生成分享链接」，而真实转存要 3–11s。

**改法**

- 阶段只由 `/api/jobs/:id` 的 `stage` 驱动（`verifying → transferring → sharing`），前端不再自己推进
- 条只在阶段区间内渐近爬升：验证 4→18%、转存 18→48%、分享 48→86%，按 `1 - e^(-t/τ)` 逼近上限，永不越界
- 拿到结果才切视图（120ms 内），不再出现「100% + 分享已就绪」的抢跑帧
- 任务 `pending` 超过 1.2s 才显示「排队中，等待转存…」，避免一闪而过
- 副标题显示「已用 N 秒」；mock 演示也按三阶段推进

**实测（两次真实转存）**

| 资源 | 起手 | 进入转存 | 进入分享 | 结果出现 | 结果前峰值 |
|---|---|---|---|---|---|
| #34 | 6% 验证 | 0.3s / 18% | 3.7s / 49.3% | 4.8s | **54.4%**（旧逻辑此刻 88%） |
| #37 | 4.1% 排队 | 0.3s / 18% | 3.4s / 56% | 4.7s | **61.3%** |

判据：结果出现前峰值 < 92%、0 次「分享已就绪」、首帧 < 20%，全部通过。

### P2 搜索后端（`src/server/`）
```
index.mjs / config.mjs / db.mjs / http.mjs
lib/pansou.mjs / lib/search.mjs / lib/hotwords.mjs
```
- 实测 `2024` → 43 条 / 7 类 / 1009ms；二次请求缓存命中 0ms
- 资源落库 43 条；`dedupKey` 按分享 ID 去重并保留提取码
- 端口 **8788**（8787 被本机占用）

### P3 转存链路（`src/server/lib/` + 前端）
```
lib/quark.mjs      QuarkSkillProvider：spawn CLI、NDJSON 解析、错误归类
lib/capacity.mjs   2h 桶路径、白名单、容量水位（normal/warn/stop/quota_stop）
lib/transfer.mjs   串行队列、三级重试、熔断、acquire/jobView/syncAccount
```
- 新接口：`POST /api/resource/:id/acquire`、`GET /api/jobs/:id`
- `db.mjs` 新增账号/桶位/任务/分享的读写封装（含 `buckets.pdir_fid` 回写）
- 前端 `api.js`：`acquire` 走真实接口 + 轮询；`modal.js` 支持阶段驱动进度、降级与失败兜底（可复制原始链接）
- 实测：
  - 资源 #25「制暴 (2024)」→ `saveas + share` **11.1 s** → `https://pan.quark.cn/s/abc123def456`（已用 `share-detail` 复核内容一致）
  - 二次 acquire → `mode:cached`，0 次 CLI 调用
  - 失效链接 #33 → 12–15 s 后 `state:failed`，文案「该分享链接已失效，换一条试试」
  - 桶目录 `/推广中转/2026-11-26-20` 已创建，`buckets.pdir_fid` 已回写
- 单测：**13/13 通过**（新增 5 个：桶路径、白名单、错误归类、重试判定）
- 截图：`p3-progress.png`（三阶段进度）

### P4 链接检测 · 桶轮转 · 容量回收（已完成，回收默认关闭）
```
lib/check.mjs      share-detail 客态检测，批量 5 条、并发 2，结论回写 resources
lib/quark-web.mjs  网页接口（Cookie 鉴权）：webListDir / resolvePath / measureTree / webDelete
lib/cleanup.mjs    回收：路径白名单、只删 sealed 桶、分批 50、失败即停、删后复核
db.mjs             迁移 v2：resources.check_at；封桶/统计/结算下游状态
lib/capacity.mjs   currentBucket 顺手封旧桶、bucketOverflow 超限告警
```
- 新接口：`POST /api/check/links`
- 搜索结果 `_state` 改为**真实状态**：`invalid/blocked → bad`、6h 内检测过 `→ ok`、否则 `pending`（前端显示「待检测」）
- 前端结果页渲染后只检测当前 Tab 前 5 条，逐个标「检测中 → 有效/失效/不确定」；已检测过的 id 本会话不重复探测
- 排序按「有效 → 不确定 → 待检测 → 失效」稳定分层，失效沉底
- `acquire` 遇到已知失效 → **立即** degraded（0 次 CLI 调用），不再白等 12s
- 队列 `verifying` 阶段改为真实预检（`share-detail`），6h 内复检跳过
- 缓存命中时会用最新检测记录覆盖 `_state`，不再返回缓存里的旧「有效」
- 实测：`check/links` 对 #25 返回 `ok` + 摘要、对 #33 返回 `bad`；`acquire` #33 直接 degraded
- 桶轮转实测：20:30 开 20 桶 → 22:05 轮转开 22 封 20 → 时钟回拨重访 20 自动重开 → 连跑 12 轮后 `sealed 12 / overflow true`
- 单测：**16/16 通过**
- 截图：`docs/screenshots/p4-states.png`（有效/失效/待检测三种徽标同屏）

**回收实测（2026-11-26 21:5x）**

| 项 | 结果 |
|---|---|
| 目标 | `/推广中转/test`（235 文件 / 0.13 GB） |
| 调用 | `POST /1/clouddrive/file/delete`，`action_type=2` |
| 返回 | `{task_id, finish:false}`（异步） |
| 容量 | 2763.012 GB → 2762.881 GB，**释放 0.131 GB** |
| 结论 | `action_type=2` 是硬删除，**不需要再清回收站**；删目录会递归删内容 |

Cookie 关键项：`__pus`（必需，HttpOnly）+ `__puus`。只有 `__puus` 时服务端返回 `31001 require login [guest]`。
Cookie 存在 `secrets/quark.cookie`（gitignore），日志只打键名不打值。

**回收默认关闭**：定时任务每 30 分钟检查，`sealed` 超过 `BUCKETS_KEEP-1` 时才会动手；
但必须 `CLEANUP_ENABLED=1` 才真删，否则只告警。手动触发用
`POST /api/admin/cleanup/run {"dry": true}` 先看清单。

> 按当前参数（2h 桶、保留 3 桶），**关闭状态下**凌晨 02:00 起 `sealed` 会到 3 个并持续增长；
> 开启后凌晨 02:00 会删掉 20:00 那个桶（含「制暴」16.6 GB）。

### P6 管理后台（已完成）

```
public/admin.html          单页：KPI / 转存图 / 容量曲线 / 任务表 / 状态面板 / 运维动作
public/js/admin.js         手写 SVG 图表（零依赖）、fetch、暂停/屏蔽/回收
public/assets/css/admin.css
src/server/lib/admin.mjs   纯函数：dayRange / fillDays / successRate / sumDaily / paginate
db.mjs                     迁移 v3：capacity_samples；dailyTransferStats / listTransfers /
                           shareStats / setResourceBlocked / insertCapacitySample
http.mjs                   checkAdminAuth：有 ADMIN_TOKEN 走 Bearer，否则仅本机
transfer.mjs               pauseInfo / setQueuePaused：暂停写 settings，重启不丢
```
- 新接口：`stats` / `transfers` / `pause` / `account/sync` / `resources/:id/block`
- 容量采样：`syncAndSample()` 每 30 分钟一条，保留 30 天，报表据此画曲线
- 统计按本地自然日聚合（`date(...,'localtime')`），成功率分母只算有结论的任务
- 实测：`stats` 补齐 7 天（`success_rate 0.4`）、`transfers` 分页 total=5、暂停/恢复往返正常、
  `cleanup dry-run` 在无 sealed 桶时返回 `list: []`
- 单测：**28/28 通过**
- 截图：`docs/screenshots/p6-admin.png`（真实数据，账号昵称已脱敏为「示例账号」）

### P6.1 后台账号密码 + 二维码（已完成）

```
src/server/lib/auth.mjs        账号密码、HttpOnly 会话（内存，24h）
src/server/lib/qr.mjs          文本 → 矩阵 → PNG（node:zlib 自写 PNG 编码）
src/server/lib/vendor/qrcode.mjs   qrcode-generator 2.0.4（MIT，原样 vendored）
http.mjs                       checkAdminAuth：Cookie 会话 / Bearer ADMIN_TOKEN / ADMIN_AUTH=off
public/admin.html              loginView + appView 两态
public/js/admin.js             boot() → /api/admin/session → 登录或进后台
```
- 凭据来源：`ADMIN_USER`+`ADMIN_PASS` > `secrets/admin.credentials` > 首启生成随机密码
- 首启日志打印一次账号密码，之后只提示文件位置；密码用 SHA-256 + `timingSafeEqual` 比对
- 登录失败统一文案，单 IP 5 次/分钟；会话存内存 → 重启后需重新登录
- 新接口：`login` / `logout` / `session` / `qr.png`
- 二维码只编码公开分享链接；`javascript:` / `file:` 等协议直接 4001
- 顺带修了路由正则未转义点号（`/api/qr.png` 会误匹配 `/api/qrXpng`）
- 修前端 bug：`.adm-login{display:grid}` 覆盖 `[hidden]`，登录后卡片仍盖在上面
- 实测：未登录 stats=401 → 登录 200 → 登出 401；二维码 6/6 反解码通过（含中文）
- 单测：**36/36 通过**（新增 8 个二维码用例）
- 截图：`p6-login.png`、`p6-admin.png`、`p5-qr.png`（二维码为示例链接，不含真实分享）

### P7 部署（已完成 · 2026-11-27）

目标：不买云主机、不开路由器端口、不备案，外网可访问。

```
新增 scripts/start-backend.cmd   生产入口：PORT/HOST/TRUST_PROXY/COOKIE_SECURE/QUARK_MIN_GAP_MS
新增 scripts/run.cmd             崩溃 5 秒拉起，日志 logs/server.log
新增 scripts/backup.mjs/.cmd     每日 VACUUM INTO 热备，保留 7 份
新增 scripts/install-autostart.cmd  注册 QuanPan-Server(onlogon) + QuanPan-Backup(04:00)
新增 docs/08-deploy.md           完整部署手册
```

**安全前置（4 项代码改动）**

| # | 问题 | 修法 |
|---|---|---|
| 1 | `ipOf` 取 XFF 第一跳，客户端可伪造 | 默认忽略转发头；`TRUST_PROXY=1` 才读，优先 `cf-connecting-ip`，XFF 取**最后一跳** |
| 2 | 后台 Cookie 无 `Secure` | `COOKIE_SECURE=1` 时加 `Secure` |
| 3 | 回收只允许本机，公网管理员用不了 | 放行「本机 / 登录会话 / Bearer」；`dry:false` 需 `confirm:"DELETE"` **且** `CLEANUP_ENABLED=1` |
| 4 | 初始密码 `admin123` 等于门开着 | 强制改密：`must_change` 标记，未改前除会话/改密/登出外全部 401 |

**凭据优先级调整**：`secrets/admin.credentials` 现在**优先于** env。
原因：后台改密写文件，若 env 仍写初始值，重启会被覆盖回默认密码。env 只做首次播种。

**实测**

| 检查 | 结果 |
|---|---|
| `admin123` 登录 | `must_change_password: true` |
| 未改密访问 stats | `4003 请先修改初始密码` |
| 改密后访问 stats | `code 0`，`must_change_password: false` |
| 伪造头 `X-Forwarded-For: 127.0.0.1` | `4003 请先登录`（未绕过） |
| 管理员会话回收 dry-run | 返回 3 个 sealed 桶清单 |
| 真删缺 confirm | `4001 真删需二次确认` |
| 杀进程后 7s | 自动拉起，`uptime_s: 2` |
| `scripts\backup.mjs` | 生成 `data/backup/app-20261127.db` 0.3 MB |
| 搜索链路 | `code 0 total 43 types 7` |
| 单测 | **36/36** |
| `node --check` 全量 | 无输出 |

**坑**

22. 真删护栏顺序错了：先查开关再查 confirm，导致 `CLEANUP_ENABLED=1` 后少了 confirm 也会直接删 → 调换顺序，confirm 在前
23. 计划任务用 `onstart` + SYSTEM 会让 `os.homedir()` 变成 `systemprofile`，夸克 CLI 找不到 → 改 `onlogon`（跑在登录用户下），代价是重启后需登录一次桌面

### P7.1 夸克账号接入（已完成 · 2026-11-27）

把两条通道搬到后台，不再依赖改文件 + 重启。

```
新增 src/server/lib/quark-auth.mjs      通道 A：login --token / unauthorize
新增 src/server/lib/quark-qrlogin.mjs   通道 B：无头 Chromium 抓扫码 Cookie
改   src/server/index.mjs               6 个 /api/admin/quark/* 端点
改   public/admin.html                  夸克账号接入卡片（两个 Tab）
改   public/js/admin.js                 loadQuark / startQr / submitToken / submitCookie
改   public/assets/css/admin.css        卡片、二维码框、textarea 样式
改   src/server/lib/quark.mjs           classify 增加 bad_auth_code（-102）
```

**两条通道的能力边界（重要）**

| 通道 | 凭据 | 能做什么 | 不能做什么 |
|---|---|---|---|
| A · 官方 Skill | OAuth 授权码 | 转存、创建分享、列目录、分享详情 | 无删除能力 |
| B · 网页 Cookie | `__pus` / `__puus` | 列目录、递归统计、删除 | 不能转存 |

这正是删除模块当初单独隔离的原因。

**实测**

| 检查 | 结果 |
|---|---|
| 授权码登录（真实码） | `code 0`，`status: install_confirmed`，**1.7s** |
| 无效授权码 | `4001 授权码无效或已过期，请重新获取`（原来误报「转存失败」） |
| 扫码发起 | `ok: true`，二维码 **45KB**，**2.4s** |
| 扫码轮询 | `state: waiting`，二维码不变则不重复回传 |
| 扫码取消 | `ok: true`，会话置 `active: false` |
| Cookie 缺 `__pus` | `4001 Cookie 里必须同时包含 __pus 和 __puus` |
| Cookie 空 | `4001 Cookie 不能为空` |
| 前端点击扫码 | 3s 内显示二维码，按钮变「取消」，提示「请用夸克 App 扫码（5 分钟内有效）」 |
| 单测 | **36/36** |

**坑**

24. 扫码发起第一次耗时 **37s**：`sleep(5000)` + 循环截图把 CDP 堵死，`captureScreenshot` 直接超时。改为「先挂 `Page.loadEventFired` 监听再导航」+ 元素轮询，降到 **2.4s**
25. 页面 `load` 完二维码 canvas 还是空白的：只判尺寸会截到一片白。改为读 `getImageData` 数暗像素（<20 个就当没画），避免把空白图返回给前端
26. 轮询每秒回传 45KB 图片 → 加 `lastQr` 比对，只有变化才回传
27. 授权码错误码 `-102` 落在 `unknown`，被映射成「转存失败，请稍后重试」 → 新增 `bad_auth_code` 分类 + 登录场景独立错误文案
28. 调试期反复改 `secrets/admin.credentials` 后忘记重启：`auth.mjs` 的 `creds` 有内存缓存，文件改了不生效 → 每次改文件都要重启
29. 扫码成功没提醒：只改了卡片里的一行小字 + 2.6s 的 toast，用户切到别处就错过 → 加顶部绿色横幅（停 8s）+ 标题闪烁（页面在后台时）+ 卡片状态格立即刷新
30. 回收 dry-run 报 `token [st invalid,code:50052]`：Cookie 失效但错误文案是原始报错，不知道该怎么办 → `quark-web.mjs` 把 50052/31001 统一映射成「Cookie 已失效，请在后台重新扫码登录」
31. 服务重启后 `cleanup_enabled` 仍是 false：残留的旧 `run.cmd` 循环占着端口，新进程起不来 → 清理所有 node + cmd 进程后重新启动
32. **扫码一直失败的真因：夸克根本没有二维码。** 检测到本机客户端登录态时，登录面板显示的是「客户端已登录」+ 头像 + 一个蓝色大按钮「确认登录」，**不显示二维码**。之前截到的 388×388 图是头像区域，不是二维码
33. 点「确认登录」点到说明文字：页面上有两处含这几个字，`点击可直接登录` 是 SPAN 说明文字。必须只认「内容精确等于『确认登录』、无子元素、宽 > 120px」的元素
34. **Cookie 判定过严**：客户端确认登录这条路径只下发 `__pus`，**没有 `__puus`**。原代码要求两个都有，所以每次登录成功都判定失败 → 放宽为「有 `__pus` 且 ≥ 3 项」
35. 轮询里截图把 CDP 堵死：`Page.captureScreenshot` 一旦卡住就是 30 秒，整个会话报废。改为**轮询完全不截图**，截图只在启动时做一次且限时 8 秒

### P7.2 回收实测（2026-11-27）

**根因链**：Cookie 失效 → 扫码拿不到 → 发现夸克走的是「客户端确认登录」而非二维码 → 自动点击 → 仍失败 → 发现 `__puus` 不存在。

**实测**

| 检查 | 结果 |
|---|---|
| 自动点「确认登录」 | `mode: confirm`，点击成功 |
| 拿 Cookie | 12 秒，19 项（含 `__pus`，无 `__puus`） |
| Cookie 可用性 | dry-run 通过，3 个桶全部可读 |
| 真删 | `-20` 删 2 项释放 16.61 GB；`-22` 删 9 项释放 336.42 GB |
| 容量核实 | 3.03 TB → **2.682 TB**，释放 **0.348 TB** |
| 单测 | 36/36 |

**坑**

36. `getSealedBuckets(3)` 只取最新 3 个，手动真删时删到的是空桶（`-02/-04/-06`）。真正有数据的 `-20/-22` 是被 30 分钟一次的自动回收删掉的 —— 两条路径的选桶策略不同，需要留意
37. 自动回收在 Cookie 刚恢复的那一刻立刻生效，41 秒删完 353 GB。这验证了「Cookie 一好，回收就通」

### P7.3 后台授权码引导修正（2026-11-27）

**问题**：后台「授权码」面板给的是一个可点的 `https://pan.quark.cn/account/authorize` 链接，
用户点进去拿不到任何授权码 —— 该地址只有 CLI 的本地 OAuth 回调服务配合时才会带 `code`。

**改法**：去掉链接，改为「去夸克网盘 App 手动获取」的 5 步引导。

```
src/server/lib/quark-auth.mjs   AUTH_PAGE → AUTH_GUIDE（app_path / ttl_min / steps / note）
src/server/index.mjs            /api/admin/quark/status 返回 auth_guide
public/admin.html               #paneSkill 换成 .adm-guide + ol#authSteps + #authGuideNote
public/js/admin.js              renderQuark 用后端 steps 渲染，删掉 authPageLink 逻辑
public/assets/css/admin.css     .adm-guide / .adm-steps / .adm-guide-warn
```

**验证**：`auth_guide` 字段正确返回；无头渲染确认 5 步与提示文案都在，`#authPageLink` 已不存在。

**坑**

38. `main.css` 有全局 `ul, li { list-style: none }`，`.adm-steps` 加了 `padding-left` 也不显示序号 → 显式写 `list-style: decimal outside`（`li` 用 `list-style: inherit`）
39. `Page.captureScreenshot` 的 `clip` 是**页面坐标**，用 `getBoundingClientRect()`（视口坐标）当 clip 会截到一片空白 → 滚动后直接整屏截图

### P7.4 重新授权后熔断未解除（2026-11-27）

**现象**：解除 Skill 授权 → 重新授权成功（后台显示「已授权 · 示例账号」「SVIP」），
但点「获取」依旧拿不到分享，看起来像「新授权没生效」。

**根因**：熔断只设不清。

```
syncAccount()  { h.ok        → 只 upsertActiveAccount，不动 pausedUntil }
               { unbound/captcha → pausedUntil = now + 30min }
runAttempts()  { reason === 'unbound' → pause('unbound', 60) }
```

解除授权后队列被熔断 60 分钟；重新授权只把账号 `health` 刷回 `ok`，
**熔断计时器仍在**，`isPaused()` 恒为真 → worker 不取任务。
实测 `/api/health` 里 `queue.paused: "unbound"`、`paused_for_ms: 3372863`（56 分钟）。

**改法**

```
transfer.mjs  新增 clearBreaker()：只清 unbound / captcha / capacity 这类自动熔断，
              manual（人工暂停）不动；清完 kick() 拉起积压任务
transfer.mjs  syncAccount() 的 h.ok 分支调用 clearBreaker()
```

挂在 `syncAccount` 而非只挂在 `login-token` 端点，是为了覆盖两条路径：
后台提交授权码（`login-token → syncAndSample → syncAccount`），
以及 CLI 侧被修好后靠 30 分钟定时探活自愈。

**验证**

| 检查 | 结果 |
|---|---|
| 修复前 `/api/health` | `paused: "unbound"`, `paused_for_ms: 3372863` |
| 重启后 `/api/health` | `paused: null`, `paused_for_ms: 0`, `quark.ok: true` |
| 真实转存 #192 | `attempts: 1`，5 秒完成 → `pan.quark.cn/s/abc123def456` |
| 分享落库 | `shares.id=12 state=valid` |
| 单测 | 36/36 |

**坑**

40. 熔断只设不清：账号恢复健康时没人去清 `pausedUntil`，用户看到的现象是「授权没生效」。
    带自动熔断的队列，恢复路径上必须有对应的解除动作，且要能区分人工暂停与自动熔断

### P7.5 后台 PanSou 管理（2026-11-27）

**问题**：后台对 PanSou 只有一行只读文本（`latency_ms · channels`），连手动重探都没有。
而「命中率低 / 47% 失效」这两件事只能靠调频道和插件解决，原来每次都要改环境变量重启。

**改法**：PanSou 是独立进程（`:8888`），本服务不启停它，只管理「怎么调它」。

```
src/server/lib/pansou.mjs   effectiveConfig() / saveConfig() / resetConfig()
                            pansouSearch / pansouHealth 改读生效配置
src/server/db.mjs           cacheOverview() / cachePurge() / deleteSetting()
src/server/index.mjs        4 个 /api/admin/pansou/* 端点
public/admin.html           「搜索源 PanSou」卡片：状态 / 参数 / 试搜 / 缓存
public/js/admin.js          loadPansou + 4 个动作 + 结果渲染
public/assets/css/admin.css .adm-src / .adm-inline / .adm-sample / .adm-ps-grid
```

**参数优先级**：`settings` 表 > 环境变量 > 内置默认。空字符串 = 不传（用 PanSou 自己默认）。
「恢复默认」是把 settings 里的行 **删掉**（`deleteSetting`），不是写成空串 —— 否则无法区分「明确清空」和「从未设置」。

**试搜为什么单独做**：只调 `pansouSearch` 不够 —— 还要过一遍 `cleanMerged()` 才能看出广告/重复占多少。
所以一次返回 `upstream_total`（上游）和 `total`（清洗后）两组数，差额就是被过滤掉的量。
试搜**不落库、不写缓存**，避免污染资源库和缓存。

**实测**

| 检查 | 结果 |
|---|---|
| `GET /pansou/status` | `health.ok:true · 3ms`，服务端频道 `tgsearchers7`，缓存 23 条（未过期 2 / 过期 21） |
| 试搜 `2024` | 上游 43 → 清洗后 43，592ms，7 类：`quark 20 / baidu 7 / uc 5 / aliyun 5 / xunlei 2 / magnet 2 / pikpak 2` |
| 试搜 `三体` | 上游 0 条 —— 命中率问题当场暴露，不是前端 bug |
| 保存参数 | `channels=tgsearchers7, timeout=9000, retries=2` → `source` 全变 `admin`，再试搜仍 43 条 |
| 非法参数 | `channels="bad name!" + timeout=50000` → `4001 频道名不合法：name!；超时需在 1000–30000 毫秒之间`，**一条都没写入** |
| 恢复默认 | 回到 `channels: [] / 8000ms / 1 次`，`source` 全变 `env` |
| 清理过期缓存 | `removed: 21`，剩 2 条未过期，与 status 里的过期数一致 |
| 前台搜索回归 | `2024` → 43 条 / 7 类 / 24ms |
| 前端渲染 | 6 行状态 + 4 列参数 + 试搜结果（含 `保留/上游` 对照）+ 缓存区，全部正确 |
| 单测 | 36/36 |

**坑**

41. `resetConfig` 一开始写成把 settings 的值设为 `''` —— 但 `''` 和「从未设置」在 `effectiveConfig` 里必须区分开
    （前者是「明确不传频道」，后者是「用 env」），改成 `deleteSetting` 才行
42. 参数表单用 `.adm-pane-grid`（`minmax(300px,1fr)`）会挤成 3+1 两行，四个字段要对齐就得单独给 `minmax(200px,1fr)`
43. 试搜的「样本」行继承 `.adm-fact .v { text-align: right }`，整块贴右边很难读 → 样本容器改成 `flex:1 + text-align:left`

### P7.6 PanSou 多源聚合（2026-11-27）

**问题**：源地址写死在 `PANSOU_BASE`，只能有一个，且改地址要停服务改环境变量重启。
而「不能一直用 localhost」是运营现实 —— PanSou 得能部署到别的机器/公网 VPS 上。

**改法**：源从「一个地址」变成「一个列表」，多源并发聚合。

```
src/server/lib/pansou.mjs   S_SOURCES + listSources / saveSources / resetSources
                            effectiveConfig().sources（base 字段移除）
                            pansouSearch(): Promise.allSettled 并发问所有启用的源，同类型数组直接拼接
                            pansouHealth(): 每源独立探活，顶层保留 ok/latency_ms/channels 兼容旧调用
src/server/index.mjs        POST /api/admin/pansou/sources（全量替换 / reset）
                            status 返回 config.sources + health.sources，test 返回 sources 明细
src/server/db.mjs           deleteSetting()（区分「删掉」与「设成空串」）
public/admin.html           源列表表格 + 添加/保存/恢复默认
public/js/admin.js          buildSourceRow / renderSources / collectSources
```

**跨源去重不需要新逻辑**：`cleanMerged()` 本来就按「`disk_type` + `dedupKey(url)`」去重。
各源返回的同类型数组先 `push(...)` 拼到一起，再交给 `cleanMerged()`，重复自然被算进 `dropped.duplicate`。

**容错**：单个源失败只记录到 `sources[i].error`，不影响整体；全部失败才抛 `1001`。
代价是总延迟等于**最慢的那个源**（并发，不是累加）。

**实测**

| 检查 | 结果 |
|---|---|
| 默认（1 源） | `alive 1/1`，`channels: [tgsearchers7]` |
| 配 3 源（1 个宕机） | `status: partial`，`alive 2/3`，宕机源 `ok:false / fetch failed` |
| 试搜 `2024`（2 源同实例） | 上游 **86** → 清洗后 **43**，`duplicate: 43`，744ms |
| 按网盘对照 | `quark 20/40 · baidu 7/14 · uc 5/10 …`（保留/上游，一眼看出重叠） |
| 前台搜索（refresh） | `total 43 / upstream_total 86 / 7 类 / 725ms` |
| 停用一个源 | 探活 `total` 从 3 降为 2，停用源不参与请求 |
| 非法输入 | `ftp://` → 不合法；`localhost:8888` 与 `localhost:8888/` → 判重复；空数组 → 至少要保留一个；`http://user:pass@…` → 拒绝 |
| 恢复默认 | 回到 `[{id:"default", base: env}]`，`origin: env` |
| 前端渲染 | 4 行源含 4 种徽标（正常/正常/连接失败/已停用），试搜「各源返回」明细正确 |
| 单测 | 36/36 |

**P7.6 追加：源行的停用 / 启用（同日）**

最初的操作列只有「删除」，且「启用」是一个原生 checkbox —— 但被 `main.css` 的全局
`input { appearance: none; border: none; background: transparent }` 剥成了空白，用户截图里那列是空的。

改成：去掉「启用」列，操作列给「停用 / 启用」+「删除」两个按钮，状态放 `tr.dataset.enabled`。

- 停用：**立即提交整表**，源仍保留在列表里，只是不参与搜索与探活
- 删除：立即提交；只剩最后一个源时前端拦住并提示「想临时关掉请用停用」（后端也有 `4001` 兜底）
- 两个动作都走 `commitSources()`：成功/失败都 `loadPansou()` 重载，界面不会停在未落库的状态

| 检查 | 结果 |
|---|---|
| 初始 | `dataset.enabled=1`、状态「正常 4ms」、按钮「停用 / 删除」 |
| 停用后 | `dataset.enabled=0`、状态「已停用」、按钮「启用 / 删除」，顶部「0 个（全部停用）」+ 红字警示 |
| 再启用 | 回到 `enabled=1`、状态「正常 2ms」、`/api/health` `alive 1/1` |
| 单测 | 36/36 |

**坑**

44. 多源后 `effectiveConfig()` 不再有 `base` 字段，但前端还在读 `d.base` → 删字段必须同时改前端，否则显示 `undefined`
45. `source`（参数来源）与 `sources`（源列表）名字太近，读代码容易混 → 参数来源改名 `origin`
46. `Promise.allSettled` 里 rejected 的 `reason.message` 只有 `fetch failed`，看不出是哪个源 → 必须用 `targets[i].name` 补上下文再展示
47. 归一化去尾斜杠后才能判重：`http://a:8888` 和 `http://a:8888/` 是同一个源，不归一化会放进两条
48. **全局 `input { appearance: none; border: none; background: transparent }` 会把原生 checkbox 剥成一片空白** ——
    用户看到「启用」列是空的，以为功能没做，其实勾选框在但不可见。
    这类表格里改用「停用 / 启用」按钮，状态放 `tr.dataset.enabled`，既不依赖 UA 外观也不会有「勾了但没保存」的中间态
49. 停用唯一一个源后，前台搜索会直接 1001 而不是降级 —— 后台必须显式红字提示
    「所有源都停用了，前台搜索会直接返回搜索服务暂时不可用」，否则用户只会看到「搜不出来」

### P7.7 网盘类型开关（只开放夸克）（2026-11-27）

**问题**：搜索结果一次冒出 7 类网盘（夸克/百度/UC/阿里/迅雷/磁力/PikPak）。
当前只想开放夸克 —— 其他网盘的资源暂时没有转存能力，点「获取」只能给原链接，
对用户是噪音。后续开放其他类型时也要走「转存到自己账号」，所以这事得分阶段。

**改法**：类型开关只影响**下发**，不影响**落库**。

```
src/server/lib/cloud-gate.mjs   新增：enabledCloudTypes / saveEnabledCloudTypes / resetEnabledCloudTypes
                                filterMerged(merged, allowSet) → { merged, total, hidden }
src/server/lib/search.mjs       缓存命中与回源两条路径都在返回前 gateMerged()
                                cachePut 仍写全量
src/server/index.mjs            GET/POST /api/admin/cloud-types；/api/cloud-types 的 enabled 改真值
public/js/render.js             renderEmpty(tabbar, tabpanel, hidden) 增加「另有 N 条…」提示
public/js/app.js                空态传入 hidden_total
public/admin.html/js/css        「开放网盘类型」13 个 chips，点一下即生效
tests/cloud-gate.test.mjs       6 个用例（过滤、隐藏计数、空结构）
```

**关键设计：缓存写全量、下发时裁剪**

如果按「只让 PanSou 返回夸克」来做，缓存里就只有夸克 —— 以后开放百度时要等 30 分钟缓存过期，
或者手动清缓存。反过来把全量存起来、只在下发时裁剪，切换类型立即对历史缓存生效。

**实测**

| 检查 | 结果 |
|---|---|
| 默认（只夸克）搜 `2024` | `total 20 / all_total 43 / hidden 23`，`types: ["quark"]` |
| 命中缓存再搜 | `cached: true`，同样是 20 / 43 / 23 —— 两条路径都过滤了 |
| 打开百度后搜同一词（旧缓存） | `cached: true`，`total 27`、`types: ["quark","baidu"]` —— **不用清缓存** |
| 只开放「移动云盘」搜 `2024` | `total 0 / hidden 43`，前台显示「另有 43 条其他网盘的结果，当前站点暂未开放」 |
| 前台渲染 | Tab 只剩「夸克」，`共 20 条结果`，20 张卡片 |
| 非法输入 | 未知类型 → 4001；空数组 → 4001（否则搜索永远空） |
| 恢复默认 | `{reset:true}` → `["quark"]` |
| 单测 | **42/42**（新增 6 个） |

**坑**

50. 类型开关如果做成「请求 PanSou 时就过滤」，缓存里就只剩那些类型 —— 切换后要等缓存过期。
    正确做法是**缓存全量、下发裁剪**，切换立即生效
51. `total` 的语义被改了（原来是清洗后总数，现在是可见数），必须同时给 `all_total`，
    否则「共 20 条 / 上游 43 条」对不上，排查时会以为数据丢了
52. 结果为空时必须区分「真没有」和「有但被类型开关挡了」—— 不把 `hidden_total` 透到前端，
    用户只会看到「没有找到相关资源」，以为站点坏了


## 5. 剩余路线

### 已修复的坑

1. `normalizeUrl` 丢 hash → 移动云盘 20 条误判重复（已保留 hash）
2. 收缩态 Logo 过大（180→64px）
3. 结果页仍显示卖点（改为跟随 `.brand.shrink`）
4. 轨道中心 Logo 被裁（上移量 208→170）
5. 轨道图标消失过多（呼吸 scale .25→.62、opacity 0→.38）
6. 同一分享带/不带 `?pwd=` 被当两个资源 → 新增 `dedupKey()`
7. `browse` 的 `file_list` 只有 5 条 → 改走 `--all --task-dir`
8. `browse` 污染项目根目录 → 显式传任务目录 + `.gitignore`
9. `41012 取消分享` 被归到 unknown → 补齐失效类错误码映射（修复前一次失效链接会重试 3 次、约 36s；修复后一次终止）
10. 搜索结果 `_state` 硬编码 `'ok'`，全部显示「有效」 → 改为按 DB 检测记录回填，未知显示「待检测」
11. 搜索缓存里存了旧 `_state`，命中时把已失效的仍返回为「有效」 → 命中时重新应用最新检测记录
12. `ensureBucket` 重访已封桶时会写进 sealed 桶 → 自动重开并封掉其他 open 桶
13. 输入框聚焦时品牌区被 `:has(input:focus)` 改高 → 点搜索按钮瞬间失焦回弹，点击目标跑掉（「点搜索没反应」的真凶）
14. `.brand` 缺 `align-content` → 网格行被拉伸，标语与卖点之间空出 100px+
15. 移动端状态徽标绝对定位压住信息行、方角溢出卡片圆角 → 改 grid 第 2 列 + `overflow:hidden`
16. 搜索框与结果卡片左右边距不一致（35 vs 15）→ 统一 `--gutter`，移动端实测两边内缩一致
17. 检测结论只写 DOM 不写数据 → 切 Tab 往返退回「待检测」且被 `checkedIds` 拦住不再重检
18. 轨道 `top:-170` 被搜索框裁切，环上图标被切一半 → 整环可见（容器 392/318）
19. Logo 用 `<a href="./">` 整页重载 + 浏览器恢复旧滚动 → 看起来「点图标没回首页」→ 原地 `goHome()`
20. 弹层复用时不重置滚动、头部随内容滚走 → `scrollTop=0` + 头部 sticky
21. 弹层进度条由前端定时器每 1.2s 硬推进：2.4s 就冲到 88% 并跳到「生成分享」，而真实转存要 3–11s → 用户看到「资源还没到，进度条先跑完了」。改为只跟后端 `stage` 推进；条在阶段内渐近爬升（4→18 / 18→48 / 48→86 封顶），拿到结果才切视图，不再有 100% 抢跑

## 5. 剩余路线

| 阶段 | 内容 |
|---|---|
| P3 | 夸克 Provider + 转存队列 + acquire/jobs（✅ 已完成） |
| P4 | 链接检测 ✅ · 桶轮转 ✅ · Cookie 删除 ✅（默认关闭，需 `CLEANUP_ENABLED=1`） |
| P5 | 推广位 + 埋点（二维码 ✅ 已完成） |
| P6 | 管理接口 + 报表 + 账号密码登录（✅ 已完成） |
| P7 | 部署：常驻 + 自启 + 热备 + 隧道 + 安全前置（✅ 已完成，见 `08-deploy.md`） |
| P8 | **其他网盘转存通道**（百度 / UC / 阿里 / 迅雷 / 115 …）—— 目前只开放夸克 |

## 6. 运行

```bash
# PanSou（已编译在 %TEMP%\pansou-src\pansou.exe）
cd %TEMP%\pansou-src && pansou.exe

# 后端（开发：单进程前台）
set "PORT=8788" && node src/server/index.mjs

# 后端（生产：环境变量 + 崩溃自动拉起）
scripts\start-backend.cmd
```

打开 <http://localhost:8788/>（自动探测 `/api/health` 走真实后端）。

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 8787 | 本机实测用 8788 |
| `PANSOU_BASE` | `http://localhost:8888` | PanSou 地址 |
| `QUARK_CLI_PATH` | `~/.qwen/skills/quarkclouddrive/scripts/quark-drive.cjs` | CLI 路径 |
| `QUARK_MIN_GAP_MS` | 3000 | 串行转存间隔，联调可设 0 |
| `TRANSFER_MAX_ATTEMPTS` | 3 | 单任务重试上限 |
| `BUCKET_HOURS` | 2 | 桶时长 |
| `BUCKETS_KEEP` | 3 | 同时保留的桶数（1 open + 2 sealed） |
| `CHECK_TTL_HOURS` | 6 | 链接检测结论有效期 |
| `CHECK_BATCH_MAX` | 5 | 单次检测批上限 |
| `CHECK_CONCURRENCY` | 2 | 检测并发（客态，不占用账号） |
| `QUARK_COOKIE_PATH` | `./secrets/quark.cookie` | 网页 Cookie 文件（回收用） |
| `CLEANUP_ENABLED` | 关闭 | 设为 `1` 才真正删除桶（否则只告警） |
| `DISPLAY_TTL_SECONDS` | 600 | 前端倒计时秒数 |
| `ACCOUNT_SYNC_MIN` | 30 | 账号探活间隔 |
| `TRUST_PROXY` | 关闭 | 前面有 cloudflared / nginx 时设 `1`，才信任转发头 |
| `COOKIE_SECURE` | 关闭 | 走 HTTPS 时设 `1`，后台 Cookie 带 `Secure` |

调试参数：`?q=2024`（搜）、`&open=1`（开第一条）、`&rid=25`（开指定资源）、`?mock=1`（纯前端）。

## 7. 待用户提供

1. TG 频道列表（提升命中率）
2. 夸克网页 Cookie（P4 删除模块）
3. 推广位形态（P5）
4. SVIP 续费（12-02 前）