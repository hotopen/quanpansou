# 全盘搜索（复刻）

复刻 `quanpan.xyz` 的前端形态，并自建后端全链路：

```
搜索 → 聚合源(PanSou) → 自有夸克账号转存 → 生成自己的分享链接
     → 绑定推广位(口令/二维码) → 埋点 → 佣金
```

> 设计文档见 [`docs/`](./docs/README.md) · 进度快照见 [`docs/PROGRESS.md`](./docs/PROGRESS.md)

---

## 当前状态

| 环节 | 状态 | 实测证据 |
|---|---|---|
| 前端页面 | ✅ | 首页/结果/弹层/移动端，截图 `docs/screenshots/` |
| 搜索链路 | ✅ | `2024` → 上游 43 条 / 7 类；**前台只开放夸克 → 20 条 1 类** |
| 网盘开放范围 | ✅ | 默认只开夸克，其余落库不下发；后台一键开关，历史缓存即时生效 |
| 链接检测 | ✅ | 15 条样本识别出 7 条失效（47%） |
| 转存 + 分享 | ✅ | 端到端 **11.1s** → `pan.quark.cn/s/0e0f8dd14403` |
| 分享复用 | ✅ | 同一资源二次获取 **0 次 CLI 调用** |
| 容量护栏 | ✅ | 2 小时桶轮转 + 水位准入 + 熔断 |
| 容量回收 | ✅ 开启 | 实测删除释放 **0.131 GB**；`CLEANUP_ENABLED=1` |
| 管理后台 | ✅ | `/admin.html`，账号密码登录，报表 `docs/screenshots/p6-admin.png` |
| 二维码 | ✅ | 弹层真实 PNG，扫码直达分享（`docs/screenshots/p5-qr.png` 为示例链接的二维码） |
| 推广位 | ❌ P5 | 弹层暂无推广文案；分享链接本身已可结算推广费 |
| 点击埋点 | ❌ P5 | 报表「点击」卡暂为 0 |
| 多网盘转存 | ❌ P8 | 目前只转存夸克；其他网盘开放后点「获取」只能给原链接 |
| 数据源质量 | ⚠️ 待办 | 单频道 47% 链接失效（后台可调频道 + 试搜验证） |

**技术链路已打通，管理后台可观测**：剩下的推广位（决定收益归因）和数据源质量
（决定用户搜不搜得到）仍是待办，前者需要先定推广位形态。

---

## 快速开始

### 前置条件

| 依赖 | 说明 |
|---|---|
| Node ≥ 22 | 需要内置 `node:sqlite`（本项目在 Node 26 上开发） |
| PanSou | 提供资源数据，默认 `http://localhost:8888` |
| 夸克 Skill | 官方 CLI 已授权，`~/.qwen/skills/quarkclouddrive/` |
| 网页 Cookie | 仅回收模块需要，放 `secrets/quark.cookie`（可选） |

### 启动

```bash
# 1. 启动 PanSou
cd %TEMP%\pansou-src
pansou.exe

# 2. 启动本项目（一个进程同时服务前端与 API）
set "PORT=8788" && node src/server/index.mjs
```

打开 <http://localhost:8788/>

启动日志会打印 PanSou、夸克账号、当前写入桶、Cookie 状态：

```
[pansou] 正常，延迟 33ms，频道 tgsearchers7
[quark] 正常：示例账号（SVIP），容量 26.00 TB，已用 2.70 TB
[bucket] 当前写入桶 /推广中转/2026-11-26-20（open 1 / sealed 0）
[cookie] 已加载（__pus, __puus, __kp, __uid），回收未开启，只做 dry-run
```

任一方不可用都不影响服务启动，获取资源会自动降级为原链接。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8787` | 端口（本机 8787 被占用，实测用 8788） |
| `HOST` | `127.0.0.1` | 监听地址 |
| `DB_PATH` | `./data/app.db` | SQLite 路径 |
| `PANSOU_BASE` | `http://localhost:8888` | 默认源地址；后台配了源列表时以后台为准 |
| `PANSOU_CHANNELS` | 空 | 频道列表，逗号分隔 |
| `SEARCH_CACHE_TTL_MIN` | `30` | 搜索缓存分钟 |
| `QUARK_CLI_PATH` | `~/.qwen/skills/.../quark-drive.cjs` | 夸克 CLI 路径 |
| `QUARK_MIN_GAP_MS` | `3000` | 串行转存间隔；联调可设 `0` |
| `TRANSFER_MAX_ATTEMPTS` | `3` | 单任务重试上限 |
| `BUCKET_HOURS` | `2` | 转存桶时长 |
| `BUCKETS_KEEP` | `3` | 保留桶数（1 open + 2 sealed） |
| `CHECK_TTL_HOURS` | `6` | 链接检测结论有效期 |
| `CHECK_BATCH_MAX` | `5` | 单次检测批上限 |
| `CHECK_CONCURRENCY` | `2` | 检测并发（客态，不占账号） |
| `ACCOUNT_SYNC_MIN` | `30` | 夸克账号探活间隔 |
| `DISPLAY_TTL_SECONDS` | `600` | 前端倒计时秒数（仅展示） |
| `QUARK_COOKIE_PATH` | `./secrets/quark.cookie` | 网页 Cookie 文件 |
| `CLEANUP_ENABLED` | 生产脚本已设 `1` | 设 `1` 才真正删除桶；`start-backend.cmd` 里已开启 |
| `ADMIN_USER` | `admin` | 后台账号 |
| `ADMIN_PASS` | 随机生成 | 后台密码；不设则首次启动生成并打印 |
| `ADMIN_TOKEN` | 空 | 脚本用 Bearer，跳过登录调用管理接口 |
| `ADMIN_AUTH` | 开启 | 设 `off` 关闭登录，退回「仅本机可访问」 |
| `TRUST_PROXY` | 关闭 | 前面有 cloudflared / nginx 时设 `1`，才信任转发头（否则防伪造 IP） |
| `COOKIE_SECURE` | 关闭 | 走 HTTPS 时设 `1`，后台会话 Cookie 带 `Secure` |

### 纯前端演示（无后端）

```bash
python -m http.server 8080 --directory public
```

打开 <http://localhost:8080/>，前端探测不到 `/api/health` 会自动回退到内置演示数据。

> 必须通过 HTTP 访问，不能双击 `index.html`：ES Module 在 `file://` 下会被浏览器拦截。

### 公网部署（本机常驻 + Cloudflare Tunnel）

不买云主机、不开路由器端口、不备案。完整步骤见 [`docs/08-deploy.md`](./docs/08-deploy.md)。

```bash
# 1. 生产启动（带环境变量 + 崩溃自动拉起）
scripts\start-backend.cmd

# 2. 注册开机自启（管理员 cmd）
scripts\install-autostart.cmd

# 3. 每日热备（已在第 2 步里注册为 04:00）
scripts\backup.cmd
```

管理后台初始密码 **`admin123`**，首次登录**强制改密**，未改密前除改密接口外全部拒绝。
公网暴露前请务必完成 `docs/08-deploy.md` §2 的安全前置。

---

## 一条资源的完整生命周期

```
用户搜索「2024」
 │
 ├─ POST /api/search
 │    ├─ 命中缓存（30 min）→ 直接返回
 │    └─ 回源 PanSou → 广告过滤 → 去重 → 元数据解析 → 评分 → 落库 → 回写缓存
 │
 ├─ 结果页渲染 350ms 后 → POST /api/check/links（当前 Tab 前 5 条）
 │    └─ share-detail（客态、不占额度）→ 有效 / 失效 / 待检测
 │        └─ 结论写回 resources.status + check_at（6h 内复用）
 │
 └─ 点「获取」→ POST /api/resource/:id/acquire
      ├─ 已有 valid 分享        → mode:cached，0 次 CLI 调用
      ├─ 已知失效（status=bad） → mode:degraded，立即给原链接
      ├─ 容量超安全线           → mode:degraded
      └─ 否则入队 → 串行 worker（并发 1）
           ├─ verifying      share-detail 预检
           ├─ transferring   saveas → /推广中转/YYYY-MM-DD-HH
           └─ sharing        share --expired-type 1（永久、无提取码）
                └─ 落库 transfers + shares，下次直接命中缓存
```

**容量回路**：转存只写当前 2 小时桶 → 到点封桶（`sealed`）→ 超过保留数时删最旧的
→ 删除成功后关联 `shares` 置 `invalid`、`transfers` 置 `deleted`。

---

## 目录结构

```
public/                     前端（静态，无构建）
├─ index.html               单页骨架（首页 / 加载 / 结果 三态）
├─ admin.html               管理后台单页
├─ assets/
│  ├─ css/main.css          基础、布局、组件、响应式
│  ├─ css/orbit.css         轨道、脉冲、粒子
│  ├─ css/guide.css         微信/QQ 引导页
│  ├─ css/admin.css         后台专属样式
│  ├─ icons/logo.svg        站点 Logo（自绘）
│  └─ img/wave.svg          标语波浪装饰（自绘）
└─ js/
   ├─ app.js                状态机、表单、轨道、事件委托、链接检测调度
   ├─ api.js                数据层（auto：有后端走 API，无后端走 mock）
   ├─ admin.js              后台：KPI、手写 SVG 图表、任务表、运维动作
   ├─ mock-data.js          演示数据生成器
   ├─ render.js             Tab、列表、标签、状态徽标、分页
   ├─ suggest.js            联想下拉 + 键盘导航
   ├─ modal.js              详情弹层 + 三阶段进度 + 倒计时 + 失败兜底
   ├─ icons.js              13 类网盘定义与图标
   ├─ util.js               转义、时间、URL 规范化、去重键、元数据、评分
   └─ toast.js              轻提示

src/server/                 后端（Node 零依赖）
├─ index.mjs                入口：路由、静态、启动日志、定时任务、优雅退出
├─ config.mjs               配置（环境变量）
├─ db.mjs                   SQLite 迁移与查询（资源/缓存/账号/桶/任务/分享/事件/采样）
├─ http.mjs                 路由匹配、JSON、限流、管理接口鉴权、静态文件
└─ lib/
   ├─ pansou.mjs            PanSou 客户端（超时、重试）
   ├─ search.mjs            搜索编排 + cleanMerged + 状态回填
   ├─ hotwords.mjs          联想词
   ├─ quark.mjs             夸克 Provider：spawn CLI、NDJSON 解析、错误归类
   ├─ quark-auth.mjs        通道 A：授权码登录（login --token）、解除授权
   ├─ quark-qrlogin.mjs     通道 B：扫码登录（无头 Chromium + CDP 抓 Cookie）
   ├─ check.mjs             链接检测：客态 share-detail，批量并发
   ├─ quark-web.mjs         网页接口（Cookie）：列目录、递归统计、删除
   ├─ cleanup.mjs           回收：白名单、只删 sealed、分批、失败即停、删后复核
   ├─ capacity.mjs          桶路径、白名单、容量水位、桶轮转
   ├─ admin.mjs             报表聚合：日期补齐、成功率、分页（纯函数）
   ├─ auth.mjs              后台账号密码、HttpOnly 会话
   ├─ qr.mjs                二维码：矩阵 → PNG（node:zlib 自写编码）
   ├─ vendor/qrcode.mjs     qrcode-generator 2.0.4（MIT，原样引入）
   └─ transfer.mjs          串行转存队列、重试、熔断、暂停、acquire / job

tests/                      单元测试（node --test，36 个用例）
scripts/                    部署脚本（生产启动 / 崩溃拉起 / 每日备份 / 开机自启）
docs/                       设计文档 01–08 + 进度快照 + 验收截图
secrets/                    本地凭据（已 gitignore）
data/                       SQLite 数据（已 gitignore）
```

---

## 已实现

### P1 · 前端

- 首页：Logo、渐变标语、波浪、三条卖点、搜索框、轨道动画（2 环 12 图标 + 脉冲 + 粒子，整环可见）
- 加载：跑马灯（11 个网盘图标无缝循环）
- 结果：Tab 分类 + 计数条（品牌色，溢出时左右渐隐）、标签（分辨率/帧率/画质/年份/集数/编码/音轨/语言）、状态徽标、无限加载
- 详情：三阶段进度 → 分享链接 / 提取码 / 一键复制 / 10 分钟倒计时 / 二维码（扫码直达）
- 进度条只跟后端真实阶段走（不再预先跑到 88% 才等结果），带「已用 N 秒」
- 结果页顶栏吸附：Logo + 搜索框常驻；点 Logo **原地**回首页（不刷新、不丢滚动）
- 交互：单击搜索即触发（指针捕获，布局位移也不丢点击）、回车后停在顶部、空词有提示
- 响应式：容器 900（≥1440 视口 1000）、移动端卡片改 grid、弹层变底部抽屉、刘海屏安全区；微信 / QQ 引导页
- 键盘可达：卡片 Enter/空格打开、Tab 条方向键切换、`:focus-visible` 焦点环

### P2 · 搜索后端

- `node:http` 路由 + JSON + 限流 + 静态文件（一个进程同时服务前端与 API）
- `node:sqlite` 建表与迁移（13 张表，对齐 `docs/02-data-model.md`）
- 搜索编排：缓存 → 回源 → 广告过滤 → 去重（按分享 ID，保留提取码）→ 元数据解析 → 评分排序 → 落库 → 回写缓存
- 前后端共用 `public/js/util.js`，清洗算法只有一份

### P3 · 转存链路

- `QuarkSkillProvider`：`spawn` 官方 CLI（注入 `CLAUDECODE=1`）、NDJSON 解析、错误归类（未授权 / 容量 / 验证码 / 链接失效 / 可重试）
- 串行队列：单并发、间隔 3s（带随机抖动）、失败退避 2/6/18s、容量与验证码熔断
- 桶位：按 2 小时切分 `/推广中转/YYYY-MM-DD-HH`，路径白名单校验，`to_pdir_fid` 回写
- 降级：账号异常 / 容量超线 / 失效链接 → 自动给原始链接

### P4 · 链接检测、桶轮转、容量回收

**链接检测**

- `POST /api/check/links`：客态 `share-detail` 批量检测（5 条/批、并发 2）
- 结果页状态改为真实三态：`有效 / 失效 / 待检测`，不再把未检测的标成「有效」
- 按「有效 → 不确定 → 待检测 → 失效」稳定分层，失效沉底
- `acquire` 遇已知失效立即降级（0 次 CLI 调用，省掉 12s 白等）
- 队列 `verifying` 阶段接真实预检，6 小时内跳过

**桶轮转**

- 写新读旧：`currentBucket()` 顺手封上一时段桶；每 10 分钟巡检
- 时钟回拨自愈：重访已封桶时自动重新置 `open`，不会写进 `sealed`
- 水位变化（normal → warn → stop）只在状态切换时记一条事件

**容量回收**

- `quark-web.mjs`：Cookie 鉴权的 `file/sort` / `file/delete`
- `cleanup.mjs`：路径白名单 → 只删 `sealed` → 每批 ≤50 → 失败即停 → 删后复核 → 事务内结算下游状态
- `POST /api/admin/cleanup/run`：仅本机，**默认 dry-run**
- 定时任务每 30 分钟检查，`sealed` 超过 `BUCKETS_KEEP-1` 就删最旧的

**实测**：`/推广中转/test`（235 文件 / 0.13 GB）→ 容量 2763.012 → 2762.881 GB，
**实际释放 0.131 GB**。`action_type=2` 是硬删除，不需要再清回收站。

> ⚠️ **自动回收已开启**（`CLEANUP_ENABLED=1`）：`sealed` 桶超过 `BUCKETS_KEEP-1` 个时，
> 每 30 分钟自动删最旧的。**前提是网页 Cookie 有效**，Cookie 失效会失败并停止。
> 手动真删还需在请求体里带 `{"dry":false,"confirm":"DELETE"}`。

### P5 · 二维码（已实现，推广文案待定）

- `GET /api/qr.png?data=<分享链接>&size=300` → PNG，前端 `<img>` 直接引用
- 生成：`qrcode-generator`（MIT，vendored 单文件）+ 自写 PNG 编码（`node:zlib`），仍然零依赖
- 弹层在拿到**真实分享**后才显示二维码；降级链接与演示链接不显示，避免扫出死链
- 扫码直达公开分享页：**不需要 Cookie、不消耗转存额度**
- 校验：用 `pngjs` + `jsQR` 反向解码，6/6 通过（含中文参数）；截图 `docs/screenshots/p5-qr.png`

### P6 · 管理后台

访问 <http://localhost:8788/admin.html>，**需要账号密码登录**。

- 初始账号 `admin` / 初始密码 `admin123`
- **首次登录强制改密**：未改前只显示改密卡片，管理接口返回 `4003 请先修改初始密码`
- 改密约束：≥8 位、非纯数字、不能等于初始密码；改完踢掉其它设备会话
- 凭据以 `secrets/admin.credentials` 为准（后台改密写这里），`ADMIN_USER`/`ADMIN_PASS` 只做首次播种
- 会话用 HttpOnly Cookie（`qp_admin`），24 小时过期；服务重启后需重新登录
- 脚本调用：设 `ADMIN_TOKEN` 用 `Authorization: Bearer`，跳过登录
- 关闭登录：`ADMIN_AUTH=off`，退回「仅本机可访问」
- **KPI 四卡**：今日转存、成功率、有效分享、点击量（点击待 P5 埋点）
- **转存图**：按天堆叠柱（成功/失败/未结算）+ 成功率折线，手写 SVG，不引库
- **容量曲线**：每 30 分钟采样一条 `capacity_samples`，保留 30 天；水位条同步
- **任务表**：状态筛选、分页、一键屏蔽/恢复资源
- **运维动作**：暂停/恢复转存（写 `settings`，重启不丢）、重探账号、回收 dry-run

报表统计按**本地自然日**聚合，成功率的分母只算已有结论的任务。

### 搜索源 PanSou（后台可操作）

PanSou 是独立进程，本服务不启停它，只管理「怎么调用它」。后台新增一张「搜索源 PanSou」卡片，五件事：

- **状态 + 重新探活**：可用源数、最快延迟、探活结论（`ok` / `partial` / `error`）、各源自报的频道/插件，以及与本次请求实际携带频道的对照
- **源列表（多源聚合）**：可增删改任意 `http/https` 地址 —— 本机、另一台机器、公网 VPS 都行。多个启用的源**并发查询**，结果按「网盘类型 + 分享 ID」**合并去重**；单个源挂掉只影响它自己，全部挂掉才报错。每行有「停用 / 启用」和「删除」：**停用**只是让它暂时不参与搜索、配置保留（换源过渡期最有用），点了立即生效；删除会直接落库
- **调用参数**：频道、插件、超时、重试字段可在线改，存 `settings`，**立即生效、重启不丢**，不用再改环境变量重启。字段旁标 `后台` / `默认` 说明当前值来自哪
- **试搜**：输入关键词直接回源，不走缓存、不写库，同时给出「上游条数 → 清洗后条数」和广告/重复过滤量、**各源返回明细**、按网盘分布、样本标题
- **搜索缓存**：关键词总数与过期分布、「清理过期」/「清空全部」
- **开放网盘类型**：13 个类型做成 chips，点一下即生效。**默认只开放夸克**，其余类型照样落库（以后开放时历史结果立刻可用）。未开放类型的条数会以 `hidden_total` 返回，前台空态据此提示「另有 N 条其他网盘的结果，当前站点暂未开放」

> 试搜专治「搜不到」：`三体` 上游 0 条 —— 一眼看出是数据源问题，不是前端 bug。
> 多源的去重效果也能直接看出来：两个源都收录时，`按网盘` 列会显示 `quark 20/40`（保留 20 / 上游 40）。
> 过期缓存不会被自动删除（`cacheGet` 命中失败只是返回 null），需要定期点「清理过期」。

**加源的前提**：PanSou 得有人跑。除了本机，可以 Docker 部署到任意一台机器（包括公网 VPS），
然后把 `http://<ip or 域名>:8888` 填进源列表。第三方公开的 PanSou 实例也能填，但可用性和内容都不归你管，不建议当主源。

**安全边界**：源地址只允许 `http/https`，不允许带用户名密码（认证走反向代理）；最多 10 个源；同一地址不能重复。
后台能填任意地址意味着能探测内网 —— 只有管理员能改，且每次改动都会写 `logEvent`。

### 夸克账号接入（后台可直接操作）

后台「夸克账号接入」卡片里有两条通道，**能力不重叠，必须都配**：

| 通道 | 凭据 | 能干什么 | 不能干什么 |
|---|---|---|---|
| **A · 官方 Skill** | 授权码（OAuth） | 转存、创建分享、列目录、分享详情 | ❌ 没有删除能力 |
| **B · 网页 Cookie** | `__pus` / `__puus` | 列目录、递归统计、**删除** | ❌ 不能转存 |

**通道 A：授权码登录**

授权码**只能在「夸克网盘 App」里手动获取**，浏览器网页拿不到：

1. 手机打开「夸克网盘 App」（或夸克 App → 网盘）
2. 进入「我的 → 登录授权管理 → 其他AI助手授权」
3. 找到本机对应的授权记录，按提示完成授权
4. 复制页面上给出的授权码（形如 `CAC-xxxxxxxx…`）
5. 粘到后台输入框，点「提交授权码」

> 授权码**有效期约 10 分钟**，过期需回 App 重新获取。登录成功后授权长期保持。
> 实测耗时约 1.7s；换号前需先点「解除授权」（解绑地址必须在夸克 App 内打开）。
> 重新授权成功后，转存队列上因旧授权失效留下的熔断会**自动解除**，无需手动点「恢复转存」。
> ⚠️ 不要把 `https://pan.quark.cn/account/authorize` 当入口直接打开 —— 那个地址要靠
> CLI 的本地 OAuth 回调服务配合才会带出 `code`，单独打开只会看到空白/报错页。

**通道 B：Cookie**

两种方式任选：

- **一键确认登录**（最快）：点「扫码登录」→ 服务自动打开夸克，检测到本机客户端登录态时**自动点「确认登录」**，约 12 秒拿到 Cookie，无需手机操作
- **扫码**：本机没有客户端登录态时，会显示二维码，用夸克 App 扫
- **粘贴 Cookie**：浏览器登录 `pan.quark.cn` 后，从开发者工具复制 `__pus`（`__puus` 不是每次都有，可以不带），整段粘贴

> 夸克在检测到本机客户端登录态时**不显示二维码**，而是给「确认登录」按钮 —— 这是最常见的路径。
> 粘贴方式零依赖，只要含 `__pus` 即可。
> 扫码依赖本机 Chromium / Chrome；`qr_available: false` 时前端禁用按钮。

**结果提示**：扫码/授权这类要等一会儿的操作，成功后会有三处提示 ——
顶部绿色横幅（停 8 秒）、页面标题闪烁（切到别的标签页也能看到）、卡片状态格立即变成「已加载」。
失败同样是红色横幅 + 具体原因。

**Cookie 失效**：回收模块返回 `Cookie 已失效，请在后台「夸克账号接入 → Cookie」重新扫码登录`。
注意**授权码登录不会刷新 Cookie**，两条通道的凭据是分开的。

---

## API

```bash
# 健康检查（PanSou / 夸克账号 / 容量水位 / 桶 / 队列 / Cookie 状态）
curl http://localhost:8788/api/health

# 搜索
curl -X POST http://localhost:8788/api/search \
  -H "Content-Type: application/json" -d '{"kw":"2024"}'

# 强制回源
curl -X POST http://localhost:8788/api/search \
  -H "Content-Type: application/json" -d '{"kw":"2024","refresh":true}'

# 联想
curl "http://localhost:8788/api/suggest?q=%E4%B8%89"

# 网盘类型
curl http://localhost:8788/api/cloud-types

# 获取资源：命中缓存直接返回，否则返回 job_id 供轮询
curl -X POST http://localhost:8788/api/resource/25/acquire \
  -H "Content-Type: application/json" -d '{}'

# 轮询任务
curl http://localhost:8788/api/jobs/1

# 批量检测链接（最多 5 条/次）
curl -X POST http://localhost:8788/api/check/links \
  -H "Content-Type: application/json" -d '{"items":[{"id":25},{"id":33}]}'

# 二维码（分享链接是公开的，不需要登录）
curl -o qr.png "http://localhost:8788/api/qr.png?data=https%3A%2F%2Fpan.quark.cn%2Fs%2F0e0f8dd14403&size=300"

# 后台登录 → 保存 Cookie → 访问管理接口
curl -c cookies.txt -X POST http://localhost:8788/api/admin/login \
  -H "Content-Type: application/json" -d '{"user":"admin","pass":"<你的密码>"}'
curl -b cookies.txt "http://localhost:8788/api/admin/stats?days=7"

# 回收 dry-run（只看清单，不删）
curl -X POST http://localhost:8788/api/admin/cleanup/run \
  -H "Content-Type: application/json" -d '{"dry":true}'

# 近 7 天报表（日报 + 成功率 + 容量曲线 + 运行状态）
curl "http://localhost:8788/api/admin/stats?days=7"

# PanSou 状态（每次调用都实时探活所有启用的源）
curl -b cookies.txt http://localhost:8788/api/admin/pansou/status

# 配多个源（全量替换；reset:true 回到环境变量的单一地址）
curl -b cookies.txt -X POST http://localhost:8788/api/admin/pansou/sources \
  -H "Content-Type: application/json" \
  -d '{"sources":[{"name":"本机","base":"http://localhost:8888","enabled":true},{"name":"VPS","base":"https://pansou.example.com","enabled":true}]}'

# 改 PanSou 调用参数（写 settings，立即生效，所有源共用）
curl -b cookies.txt -X POST http://localhost:8788/api/admin/pansou/config \
  -H "Content-Type: application/json" -d '{"channels":"tgsearchers7","timeout_ms":8000,"retries":1}'

# 试搜（不走缓存、不落库，用来看命中率）
curl -b cookies.txt -X POST http://localhost:8788/api/admin/pansou/test \
  -H "Content-Type: application/json" -d '{"kw":"2024"}'

# 清过期搜索缓存（mode=all 全清）
curl -b cookies.txt -X POST http://localhost:8788/api/admin/pansou/cache/clear \
  -H "Content-Type: application/json" -d '{"mode":"expired"}'

# 看当前开放的网盘类型
curl -b cookies.txt http://localhost:8788/api/admin/cloud-types

# 打开百度（默认只开夸克；reset:true 回到只夸克）
curl -b cookies.txt -X POST http://localhost:8788/api/admin/cloud-types \
  -H "Content-Type: application/json" -d '{"types":["quark","baidu"]}'

# 任务列表（可按状态过滤）
curl "http://localhost:8788/api/admin/transfers?state=failed&page=1&size=20"

# 暂停 / 恢复转存
curl -X POST http://localhost:8788/api/admin/pause \
  -H "Content-Type: application/json" -d '{"paused":true,"minutes":60}'

# 屏蔽资源（之后 acquire 直接给原链接）
curl -X POST http://localhost:8788/api/admin/resources/25/block \
  -H "Content-Type: application/json" -d '{"blocked":true}'
```

管理接口默认仅本机可访问；设了 `ADMIN_TOKEN` 需加 `-H "Authorization: Bearer <token>"`。

响应统一为 `{ code, msg, data }`，错误码见 `docs/03-api.md`。

---

## 调试参数

| 参数 | 作用 |
|---|---|
| `?q=三体` | 直接进入该关键词的结果页 |
| `?q=三体&open=1` | 结果页渲染后自动打开第一条详情 |
| `?q=2024&rid=25` | 直接打开 id=25 的资源（须在该关键词结果里） |
| `?mock=1` | 强制使用内置演示数据 |
| `?mock=0` | 强制走后端 API（失败就报错，便于排查） |

示例：<http://localhost:8788/?q=2024&rid=25>

---

## 运维

```bash
# 单元测试
node --test tests

# 纯逻辑冒烟（不依赖后端）
node smoke.mjs

# 语法检查
for %f in (src\server\*.mjs src\server\lib\*.mjs public\js\*.js) do @node --check "%f"

# 看一眼当前桶与容量
curl -s http://localhost:8788/api/health | findstr buckets

# 打开管理后台（报表 / 任务 / 暂停 / 回收）
start http://localhost:8788/admin.html

# 回收 dry-run
curl -X POST http://localhost:8788/api/admin/cleanup/run \
  -H "Content-Type: application/json" -d '{"dry":true}'
```

**换 Cookie**：把新的 `__pus` / `__puus` 写进 `secrets/quark.cookie`，重启服务即可（`/api/health` 的 `quarkWeb.cookie_loaded` 会变 `true`）。

**改后台密码**：登录 `/admin.html` → 顶部「改密码」。也可直接编辑 `secrets/admin.credentials`（`pass` 字段）后重启。
**忘了密码**：把 `secrets/admin.credentials` 改成 `{"user":"admin","pass":"admin123","must_change":true}` 再重启，会重新走强制改密流程。
**回收真删**：需同时满足 `CLEANUP_ENABLED=1` 且请求体带 `{"dry":false,"confirm":"DELETE"}`，两者缺一不删。

**崩溃恢复**：`transfers` 表有 `uq_transfer_active` 部分唯一索引，重启不会重复入队；
卡在 `running` 的历史任务需人工置 `failed` 后重新获取。

---

## 已知限制

| 限制 | 说明 | 计划 |
|---|---|---|
| PanSou 命中率 | 单频道中文词可能 0 条，47% 链接失效 | 后台可直接调频道/插件并试搜验证 |
| 检测覆盖范围 | 只检测当前 Tab 前 5 条，其余显示「待检测」 | 滚动增量检测（可选） |
| 自动回收 | 已实现但默认关闭 | 先 dry-run 观察几天再开 |
| 搜索缓存 | 过期条目不会自动删，会一直堆在库里 | 后台「搜索源 PanSou → 清理过期」 |
| Cookie 有效期 | 过期后回收停止（转存走 CLI，不受影响） | 失效时重取 `__pus` |
| 网盘图标 | 品牌色圆角 + 字母，非官方图形 | P5 换 simple-icons |
| 网盘范围 | 只开放夸克；其他类型的资源已落库但不展示 | 后台「开放网盘类型」一键开启 |
| 多网盘转存 | 只有夸克走真实转存，其他网盘只能回原链接 | **P8**：按网盘逐个接 `saveas + share` |
| 推广位文案 | 弹层暂不展示推广语；二维码已可用 | P5 |
| 报表体积 | `transfers.size_bytes` 未记录，报表显示「—」 | 按需补 `browse` |
| 点击统计 | 埋点未接，后台点击卡为 0 | P5 |
| 多账号 | 仅单账号，换号需手动 | P4 剩余 |

---

## 发布前的自查

仓库里**不该**出现这些（`.gitignore` 已排除，克隆后自己生成）：

| 路径 | 里面是什么 | 泄露后果 |
|---|---|---|
| `secrets/quark.cookie` | 网页 Cookie（`__pus` 等） | 等同账号控制权，别人可代你删文件 |
| `secrets/admin.credentials` | 后台账号密码 | 可直接登录后台 |
| `data/app.db` | 资源 / 任务 / 分享 / 账号 | 含真实分享链接与账号信息 |
| `logs/` | 运行日志 | 含本机绝对路径、账号昵称、报错栈 |
| `.qwen/tmp/` | 临时截图与调试脚本 | 可能含真实链接 / 昵称 |

上传前跑一遍（都应无输出，或只有 `xxxx` 占位）：

```bat
git ls-files | findstr /I "secrets\\ data\\ logs\\"
```

文档与截图里已做脱敏：真实授权码、分享链接一律用 `CAC-xxxx…` /
`pan.quark.cn/s/abc123…` 占位，后台截图里的账号昵称显示为「示例账号」。
`scripts/` 下的脚本都用 `%~dp0` 定位项目根，克隆到任意目录都能直接跑。

---

## 风险与边界

- **协议风险**：转存他人分享再公开分发，通常违反网盘用户协议；平台有频控与设备侧风控，账号存在被封可能。
- **版权风险**：资源版权归权利人，二次分发有侵权风险；建议保留投诉下架入口。
- **运营风险**：SVIP 若未续费，26 TB 赠送空间回落，容量公式失效。
- **凭据风险**：网页 Cookie 等同账号控制权，只存本地 `secrets/`，日志只打键名不打值。

本项目**不做**：验证码绕过、设备指纹伪造、多账号轮换规避风控。