# 实施路线图

> 依赖顺序严格：先能搜，再能转，再能回收，最后谈推广与统计。
> 每阶段结束必须有可演示的结果，不做"全部写完再联调"。

---

## 依赖关系

```
P1 前端静态          ✅  （+ P1.1 交互/自适应 ✅、P1.2 进度条 ✅）
   └──► P2 搜索链路  ✅
          └──► P3 转存与分享  ✅
                 └──► P4 容量与回收  ✅
                        ├──► P5 二维码 ✅ / 推广位·埋点 ⏳
                        ├──► P6 管理后台  ✅（含账号密码登录）
                        └──► P7 部署      ✅（常驻 + 自启 + 热备 + 隧道）
```

P4 的 Cookie 依赖用户提供；未提供时 P4 只交付水位护栏，删除延后。

---

## P1 · 前端静态站

**范围**

- `public/` 目录、CSS 变量、图标资源（自绘 + simple-icons）
- 首页：品牌区、搜索框、轨道动画、粒子、加载态
- 结果页：Tab、列表、标签、无限加载、空态、错误态
- 详情弹层、Toast、联想下拉
- 响应式三档、微信引导页
- 全部使用静态 mock 数组（不接后端）

**DoD**

- `python -m http.server 8080` 打开即可完整体验
- 三态切换、动效、移动端正常
- 无外网依赖

**风险**：图标缺失导致观感偏差 → 用品牌色 + 短名兜底，统一尺寸。

---

## P1.1 · 交互与自适应修复（✅ 2026-11-26）

用户反馈的四个问题全部定位到根因，细节见 `PROGRESS.md` → P1.1。

| 现象 | 根因 | 结论 |
|---|---|---|
| 点搜索没反应、要连点 | `:has(.search-input:focus)` 让品牌区在聚焦时变高 → 按按钮瞬间失焦回弹，点击目标跑掉 | 删规则 + 指针捕获提交 + 400ms 去重 |
| 回车后画面滑动 | 同一个回弹 + 提交后没复位滚动 | `blur()` 收键盘 + `scrollTo(0,0)` + `scrollRestoration=manual` |
| 点图标不回首页 | `<a href="./">` 整页重载，且浏览器恢复旧滚动位置 | 原地 `goHome()`（140ms，无刷新） |
| 元素互相挤压 | `.brand` 缺 `align-content`；移动端徽标绝对定位压字；搜索框与卡片内缩不一致 | `align-content:center`；卡片改 grid；统一 `--gutter` |

**附带**：结果页顶栏吸附、轨道整环可见、Tab 溢出渐隐、弹层 sticky 头、键盘可达、iOS 细节、桌面容器 720→900（≥1440 视口 1000）。

**DoD**：交互回归 26 项通过；9 档断点（360–1920 + 横屏）无横向溢出；单测 36/36。

---

## P1.2 · 进度条诚实化（✅ 2026-11-26）

| 项 | 内容 |
|---|---|
| 问题 | 进度条由前端 `setInterval(1200ms)` 硬推，2.4s 就到 88% 且标成「生成分享」，真实转存要 3–11s |
| 改法 | 阶段只由 `/api/jobs/:id` 的 `stage` 驱动；条在阶段区间内渐近爬升（4→18 / 18→48 / 48→86）；拿到结果才切视图 |
| 附带 | `pending` 超 1.2s 才显示「排队中」；副标题显示「已用 N 秒」；mock 演示同样按三阶段推进 |
| 实测 | 结果出现前峰值 54.4% / 61.3%（旧逻辑同一时刻 88%），无「100% + 就绪」抢跑帧 |

---

## P2 · 后端骨架 + 搜索

**范围**

- `node:http` 路由、JSON 解析、统一错误、限流
- `node:sqlite` 连接、迁移、WAL
- PanSou 客户端（多频道、超时、重试）
- 搜索编排：缓存 → 回源 → 归一化 → 去重 → 广告过滤 → 元数据 → 评分 → 落库
- `GET /api/health`、`/api/cloud-types`、`POST /api/search`、`/api/suggest`
- 前端切换到真实 API

**DoD**

- 搜「流浪地球2」能返回真实链接（命中取决于频道，允许 0 条但要正确展示空态）
- 第二次同词命中缓存（`cached: true`）
- 结果写入 `resources`，重启不丢
- `node --test` 覆盖 normalize/meta/score

**风险**：PanSou 单词命中率低 → 增加频道、预热热门词、允许用户 `refresh`。

---

## P3 · 转存与分享（✅ 已完成 2026-11-26）

**实测结论（T1–T14）**

1. `saveas` 返回 `save_as.save_as_top_fids[]`，可直接给 `share` ✅
2. `share` 返回 `share_url`；`url_type=1` 无提取码 ✅
3. `--expired-type 1` = 永久（2100-01-01）✅
4. `browse` 的预览只有 5 条，全量需 `--all --task-dir` ✅
5. 频控：单资源端到端 11.1s，未见异常 ✅

**已交付**

- `QuarkSkillProvider`（spawn + NDJSON 解析 + 错误归类）
- 转存队列（串行 + 三级退避重试 + 熔断 + 幂等）
- `POST /api/resource/:id/acquire`、`GET /api/jobs/:id`
- 前端三阶段进度、倒计时、复制、失败兜底（复制原始链接）
- 降级逻辑（容量/账号/失效 → 原链接）
- 单元测试 13/13

**DoD 验收**

| 标准 | 结果 |
|---|---|
| 点「获取」→ 12s 内拿到可用分享链接 | ✅ 11.1s，`share-detail` 复核内容一致 |
| 同一资源再次点击 → 命中缓存，1s 内返回 | ✅ `mode:cached`，0 次 CLI 调用 |
| 人为制造失败 → 前端显示原因并可重试 | ✅ 失效链接 12–15s 后 failed + 中文文案 |

**遗留到 P4**：`acquire` 前未做 `share-detail` 预检（P3 优先缩短首次等待），失效链接会浪费一次 `saveas`（约 12s，不占容量）。上游样本 47% 失效，值得补。

---

## P4 · 容量与回收

**先做实测（T6–T8，需 Cookie）**

1. 网页删除接口的参数与 `action_type`
2. 能否删除非空目录
3. Cookie 保活时长

**范围与进度**

| 项 | 状态 |
|---|---|
| 链接预检（`share-detail` 客态）+ 前端真实状态徽标 | ✅ 2026-11-26 |
| `POST /api/check/links`（5 条/批、并发 2、6h 缓存） | ✅ |
| `buckets`：2 小时轮转、封桶、开桶、时钟回拨自愈 | ✅ |
| 水位计算、准入、`stop/quota_stop` 降级、水位变化告警 | ✅ |
| 定时器：封桶巡检（10 分钟）、账号探活（30 分钟） | ✅ |
| `cleanup.mjs`：白名单、FID 校验、批量删除、失败熔断 | ✅ 实测释放 0.131 GB |
| `POST /api/admin/cleanup/run`（仅本机，默认 dry-run） | ✅ |
| 回收调度（30 分钟巡检，`sealed` 超限删最旧） | ✅ 默认关闭，需 `CLEANUP_ENABLED=1` |
| 账号池：多账号、`is_active` 切换、失效账号绕过 | ⏳ |
| 容量骤降探测（24h 内跌 >30%）| ⏳ |
| `POST /api/admin/cookie`（网页上传 Cookie） | ⏳ 当前用本地文件 |

**DoD 现状**

| 标准 | 结果 |
|---|---|
| 失效链接不再浪费 `saveas` | ✅ 立即降级，0 次 CLI 调用 |
| 结果页不再把未检测的标「有效」 | ✅ 三态：有效 / 失效 / 待检测 |
| 桶按时段轮转，sealed 超限告警 | ✅ 自检脚本 12 轮验证 |
| 手动触发回收，桶内文件被删，容量下降 | ✅ 0.131 GB 实测释放 |
| 删除后关联分享置 `invalid` | ✅ `settleBucketDeletion()` 事务内完成 |
| 白名单外路径被拒绝并留痕 | ✅ `assertBucketPath` + `events(cleanup_reject)` 路径 |
| 模拟容量 85% → 转存停止 + 前端降级 | ✅ `admit()` 拦在入队前（代码路径已通，未实测触发） |

**风险**：删除接口变更或风控 → 失败即停 + 告警；最差退回人工清理。

---

## P5 · 二维码 ✅ / 推广位与埋点 ⏳

> **2026-11-26 更新**：二维码已实现。分享链接本身是公开的，扫码不需要 Cookie；
> 用户确认「不论口令、二维码还是分享链接都能拿到推广费」。

**已完成：二维码**

- `GET /api/qr.png?data=<公开链接>&size=` → PNG（`qrcode-generator` vendored + 自写 PNG 编码）
- 弹层只在拿到**真实分享**时展示；降级链接/演示链接不展示，避免扫出死链
- 反向解码验证 6/6（`pngjs` + `jsQR`，含中文参数）
- 截图 `docs/screenshots/p5-qr.png`

**剩余范围**

- 推广位文案与 `promo_slots` 加权选择（已建表，未接业务）
- `POST /api/track-click` + `clicks` 聚合（管理后台「点击」卡已预留）

**DoD**

- 每次获取返回推广位（无可用时 `promo=null` 不报错）
- 点击写入 `clicks`，管理后台「点击」卡从 0 变为真实数据

**风险**：推广位格式未定 → 先用占位 URL，后替换。

---

## P6 · 管理后台（✅ 已完成 2026-11-26）

**范围**

- `GET /api/admin/stats?days=7` — 日报 + 容量曲线 + 运行状态
- `GET /api/admin/transfers?state=&page=` — 任务分页
- `POST /api/admin/pause` — 暂停 / 恢复转存
- `POST /api/admin/account/sync` — 立即重探账号并采样容量
- `POST /api/admin/resources/:id/block` — 屏蔽资源
- 单页报表 `public/admin.html`（KPI + 两张手写 SVG 图 + 任务表 + 状态面板）

**DoD 验收**

| 标准 | 结果 |
|---|---|
| 能看到日转存量/成功率/容量曲线/点击量 | ✅ 点击量为 0（P5 埋点未接，卡片已注明） |
| 能一键暂停转存 | ✅ 写 `settings`，重启后仍生效 |
| 页面可远程访问时需鉴权 | ✅ 设 `ADMIN_TOKEN` 走 Bearer，未设仅本机 |
| 容量曲线有历史 | ✅ 每 30 分钟采样，保留 30 天（新库需运行一段时间才有曲线） |

**设计取舍**

- 图表手写 SVG，不引第三方库（延续零依赖）
- 统计日期用 `date(...,'localtime')`，避免 UTC 与本地日期错位
- 成功率分母只算「有结论」的任务，`deleted` 不算失败
- 页面 30 秒自动刷新，只在 `document.hidden === false` 时请求

**遗留**

- 报表里 `size_bytes` 恒为 0：`transfers` 未记录体积（可在 share 后用 `browse` 补，但多一次 CLI 调用，暂不做）
- `POST /api/admin/cookie` 未实现，Cookie 仍走本地文件

---

## P7 · 部署（✅ 已完成 2026-11-27）

**目标**：不买云主机、不开路由器端口、不备案，让外网能访问。

**形态**：本机常驻 + Cloudflare Tunnel 出站打洞。完整手册见 [`08-deploy.md`](./08-deploy.md)。

**为什么省不掉「一台机器」**：转存要 spawn 本机夸克 CLI、队列与定时任务要长驻进程、SQLite 要持久状态。

**范围**

- `scripts/start-backend.cmd` — 生产入口（PORT / HOST / TRUST_PROXY / COOKIE_SECURE / QUARK_MIN_GAP_MS）
- `scripts/run.cmd` — 崩溃 5 秒自动拉起
- `scripts/backup.mjs` / `.cmd` — 每日 `VACUUM INTO` 热备，保留 7 份
- `scripts/install-autostart.cmd` — 注册 `QuanPan-Server`(onlogon) + `QuanPan-Backup`(04:00)

**安全前置**

| 项 | 修法 |
|---|---|
| `ipOf` 信任伪造 XFF | 默认忽略；`TRUST_PROXY=1` 才读，优先 `cf-connecting-ip`，XFF 取最后一跳 |
| Cookie 无 Secure | `COOKIE_SECURE=1` 时加 |
| 回收只允许本机 | 放行登录会话；`dry:false` 需 `confirm:"DELETE"` **且** 开关开启 |
| `admin123` 等于门开着 | 强制改密，未改前除会话/改密/登出外全部 401 |

**DoD 验收**

| 标准 | 结果 |
|---|---|
| 公网可访问 | ⏳ 待你配域名与隧道（代码与脚本已就绪） |
| 伪造转发头无法绕过鉴权 | ✅ 返回 `4003 请先登录` |
| 初始密码必须改 | ✅ `admin123` 登录 → `must_change_password: true`；未改密访问 stats → `4003` |
| 管理员可远端回收 | ✅ dry-run 返回 3 个 sealed 桶 |
| 真删有二次确认 | ✅ 缺 `confirm` → `4001` |
| 进程崩溃自愈 | ✅ 杀掉后 7s 内拉起（`uptime_s: 2`） |
| 每日备份可用 | ✅ `app-20261127.db` 0.3 MB |

**设计取舍**

- 用系统任务计划，不装 nssm / pm2 / Docker（延续零依赖）
- `onlogon` 而非 `onstart`：夸克 CLI 路径依赖 `os.homedir()`，SYSTEM 账号下会指向 `systemprofile`
- 凭据以 `secrets/admin.credentials` 为准，env 只做首次播种（否则改密后重启会被覆盖回默认密码）
- 不启用 Cloudflare Access（用户选择开放访问），靠 WAF 限流 + 后台密码

**遗留**

- 重启后需登录一次桌面（`onlogon` 的代价）
- `logs/server.log` 无切割，几十 MB/月，按需手动清

---

## 每阶段的完成定义（统一）

| 要求 | 说明 |
|---|---|
| 代码可运行 | `node src/server/index.mjs` 无报错 |
| 测试 | 纯逻辑模块有 `node --test` 用例 |
| 文档同步 | 变更写入对应 `docs/*.md` |
| 可演示 | 你能在浏览器里点出来 |
| 无回归 | 上一阶段验收项仍通过 |

---

## 关键路径上的三个"卡点"

| 卡点 | 阶段 | 状态 | 结论 |
|---|---|---|---|
| PanSou 命中率 | P2 | ⚠️ 未根治 | 单频道只有 43 条且 47% 失效；需加频道/插件 |
| FID 获取方式 | P3 | ✅ 已解决 | `save_as.save_as_top_fids[]` 可直接分享 |
| 链接有效性 | P4 | ✅ 已解决 | 客态 `share-detail` 预检 + 结果页三态徽标 |
| 删除接口可行性 | P4 | ✅ 已解决 | `action_type=2` 硬删除，实测释放 0.131 GB |

四个卡点只剩「命中率」没根治——那是数据源问题，靠加频道/插件，不靠代码。

---

## 现在需要你提供的三样

| # | 内容 | 用于 |
|---|---|---|
| 1 | 设计文档确认（尤其 10 分钟展示 / 容量回收 / Cookie 删除） | P0 签字 |
| 2 | TG 频道列表（或确认先单频道） | P2 命中率 |
| 3 | 夸克网页版 Cookie（`__pus` / `__puus`） | P4 删除模块 |

Cookie 请通过本地文件或 `POST /api/admin/cookie` 提供，不要贴在聊天里长期留存。