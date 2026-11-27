# 全盘搜索 · 系统设计文档

> 版本 v0.1（设计稿，待确认）
> 日期 2026-11-26
> 范围：前端复刻 + Node 后端全链路 + 夸克转存 + 容量回收

---

## 1. 项目定位

复刻 `quanpan.xyz` 的前端形态，并实现其背后的完整商业链路：

```
用户搜索 → 聚合源取资源 → 自有夸克账号转存 → 生成自己的分享链接
        → 绑定推广位（口令/二维码）→ 用户保存 → 埋点统计 → 佣金结算
```

与原站的区别：原站后端私有、数据私有；本项目后端自建、数据源用 PanSou、转存用夸克官方 Skill。

---

## 2. 目标与非目标

### 目标

| # | 目标 | 验收标准 |
|---|---|---|
| G1 | 前端视觉与交互高度还原 | 首页/结果/详情/响应式与对照截图一致 |
| G2 | 真实可用的搜索 | 输入关键词返回真实网盘链接，支持分类 Tab |
| G3 | 真实转存与分享 | 点击「获取」能转存到自有账号并返回可用分享链接 |
| G4 | 容量可控 | 26T 容量下，每天 500 资源不爆仓，水位可观测 |
| G5 | 推广位与埋点 | 每个「获取」绑定推广位，点击可统计 |
| G6 | 故障可降级 | 账号异常时自动降级为「给原链接」，站点不崩 |

### 非目标（本期不做）

- 自建抓取爬虫网络（用 PanSou 回源）
- 管理后台完整 UI（只留接口，后期补）
- 多账号矩阵与风控规避
- 绕过验证码、伪造设备指纹

---

## 3. 已实测的硬约束（设计前提）

以下均为本机实测结果，不是推测：

| # | 事实 | 影响 |
|---|---|---|
| C1 | PanSou 可在 Windows 本机编译运行（Go 1.25 工具链自动下载），端口 8888，`/api/health` 正常 | 搜索源可用，但需加频道/缓存提升命中率 |
| C2 | PanSou 单频道 `tgsearchers7` 对中文冷门词命中率为 0 | 必须做本地搜索缓存与多频道 |
| C3 | 夸克官方 Skill 1.0.25 共 28 个命令，**无任何删除/清空能力** | 容量回收必须走 Cookie 独立模块 |
| C4 | `share --expired-type` 为数字枚举，最小粒度只到「天」 | 10 分钟失效无法靠分享有效期实现 |
| C5 | `saveas` 支持 `--to-pdir-path` 指定保存目录 | 目录轮转回收方案可行 |
| C6 | `get-user-info` 返回容量与已用空间 | 水位护栏可自动判断 |
| C7 | 账号：SVIP，**26 TB 为赠送空间**（标准 SVIP 仅 6 TB，最高 10 TB），已用 2.68 TB，2026-12-02 到期 | 容量不能写死；必须参数化并支持换号 |
| C7b | 赠送空间可能有独立有效期，`get-user-info` 未返回该字段 | 到期后容量骤降，需提前探测并在水位上留冗余 |
| C8 | `node:sqlite` 在 Node 26 可用（已实测） | 后端可零依赖，无需 npm install |
| C9 | 夸克 CLI 需 `CLAUDECODE=1` 环境变量才能通过 Agent 环境检测 | 服务端 spawn 时必须注入该变量 |

---

## 4. 总体架构

```
┌────────────────────────── 浏览器 ──────────────────────────┐
│  静态前端（原生 HTML / CSS / ES Module，无构建）              │
│  首页 · 搜索 · 结果 Tab · 详情弹层 · 10 分钟倒计时 · 二维码    │
└──────────────────────────────┬─────────────────────────────┘
                               │ HTTPS / JSON
┌──────────────────────────────▼─────────────────────────────┐
│  Node 服务（零依赖：node:http + node:sqlite）                │
│                                                             │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐   │
│  │ search   │  │ transfer │  │ cleanup  │  │  promo   │   │
│  │ 编排+缓存 │  │ 调度+状态 │  │ 回收+水位 │  │ 口令+二维码│   │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └──────────┘   │
│       │             │             │                         │
│  ┌────▼─────┐  ┌────▼─────┐  ┌────▼─────┐                  │
│  │ PanSou   │  │ Quark    │  │ Quark    │                  │
│  │ HTTP     │  │ Skill    │  │ Web API  │                  │
│  │ :8888    │  │ (spawn)  │  │ (Cookie) │                  │
│  └──────────┘  └──────────┘  └──────────┘                  │
│                                                             │
│  SQLite（WAL）：resources / transfers / shares / buckets /   │
│                  clicks / promo_slots / search_cache / …     │
└─────────────────────────────────────────────────────────────┘
```

### 三条外部依赖

| 依赖 | 协议 | 用途 | 失效影响 |
|---|---|---|---|
| PanSou | HTTP POST `/api/search` | 取原始分享链接 | 搜索降级为"仅本地缓存" |
| 夸克 Skill | 子进程 `node quark-drive.cjs` | 转存、建分享、查容量 | 转存降级为"给原链接" |
| 夸克网页 API | HTTP + Cookie | 删除文件、回收容量 | 容量只增不减，触发水位停转 |

---

## 5. 三条核心数据流

### 5.1 搜索

```
前端 POST /api/search {kw}
  → 规范化关键词 kw_norm
  → 查 search_cache（未过期直接返回，命中缓存 0 网络请求）
  → 未命中：调 PanSou（多频道，超时 8s）
  → 归一化：URL 规范化 → 去重 → 过滤广告 → 解析元数据 → 评分
  → 写入 resources（UPSERT，按 disk_type + url_norm 唯一）
  → 写入 search_cache（TTL 30 分钟）
  → 返回 merged_by_type
```

**关键点**：搜索结果必须落 `resources` 表。这是"内部库"的雏形——搜过的词越多，本地库越厚，对 PanSou 的依赖越弱。

### 5.2 获取（转存 + 分享）

```
前端 POST /api/resource/:id/acquire
  → 查活跃 transfer（同资源只允许一个）
      ├─ 有 succeeded 且 share 有效 → 直接返回分享（0 转存）
      ├─ 有 running → 返回 job_id 让前端轮询
      └─ 无 → 创建 transfer 任务，入队
  → Worker 执行：
      1. 容量准入检查（used/capacity < 85%）
      2. quark saveas --url --passcode --to-pdir-path <当前桶>
      3. browse/搜索拿到 file_fid + 真实大小
      4. quark share <fid> --title ... --expired-type <最长>
      5. 落 shares 表，更新 transfer=succeeded
  → 前端轮询 GET /api/jobs/:id
  → 成功后返回 share_url + passcode + 展示用倒计时(600s) + 推广位
```

**状态机**：

```
pending ──► running ──► succeeded ──► deleted
                 │                 └► invalid（文件被清理/分享被撤）
                 └► failed ──重试≤3──► failed_terminal
                          └─► degraded（不转存，直接给原链接）
```

### 5.3 容量回收（每 2 小时）

```
定时器（每 2h）
  → 关闭当前桶（sealed，新建下一个桶）
  → 选出"最旧且所有文件均已过期"的桶
  → cleanup 模块：
      1. 白名单校验路径前缀 /推广中转/
      2. 官方 CLI browse 列出桶内 FID（校验一致性）
      3. Cookie 调网页删除接口（按 FID 批量 / 删目录）
      4. 校验：桶内应为空；关联 shares 置 invalid
      5. 记录 deleted_count；失败重试 3 次 → 告警
```

**为什么先关桶再删**：避免正在转存的文件被删。桶是"时间分片"，写新读旧，天然隔离。

---

## 6. 模块划分

```
src/server/
├─ index.mjs            入口：路由注册、定时器、优雅退出
├─ config.mjs           配置加载（env + settings 表）
├─ db.mjs               SQLite 连接、迁移、事务封装
├─ http.mjs             路由、JSON 解析、统一错误响应、限流
├─ util/
│   ├─ normalize.mjs    URL 规范化（含 pwd 提取）
│   ├─ meta.mjs         标题元数据解析（4K/HDR/HEVC/字幕/年份/集数）
│   ├─ score.mjs        相关性 + 新鲜度评分、广告过滤
│   └─ time.mjs         相对时间、桶名计算
└─ modules/
    ├─ search.mjs       搜索编排：缓存 → PanSou → 归一化 → 落库
    ├─ pansou.mjs       PanSou HTTP 客户端（多频道、重试、超时）
    ├─ transfer.mjs    转存任务队列（串行 + 令牌桶）
    ├─ quark.mjs       夸克 Skill Provider（spawn，注入 CLAUDECODE=1）
    ├─ share.mjs       分享创建与缓存复用
    ├─ cleanup.mjs     Cookie 删除模块（独立、低频、白名单）
    ├─ capacity.mjs    容量水位、准入、告警
    ├─ promo.mjs       推广位选择、短链、二维码生成
    ├─ track.mjs       点击埋点与聚合
    └─ links.mjs       链接有效性检测（简化版，可选）
```

前端：

```
public/
├─ index.html
├─ assets/
│  ├─ css/{main,orbit,guide}.css
│  ├─ icons/*.svg          13 网盘图标 + 站点 logo + UI 图标 sprite
│  └─ img/wave.svg
└─ js/
   ├─ app.js               视图状态机、表单、清除、微信引导
   ├─ api.js               fetch 封装、错误码映射
   ├─ render.js            Tab/列表/标签/加载更多/空态/错误态
   ├─ suggest.js           联想下拉 + 键盘导航
   ├─ modal.js             详情弹层 + 倒计时
   ├─ check.js             检测状态徽标（可选）
   └─ util.js              escapeHtml / 相对时间 / 剪贴板 / 历史
```

---

## 7. 技术选型与理由

| 层 | 选择 | 理由 |
|---|---|---|
| 前端 | 原生 HTML + CSS + ES Module | 与原站同构，零构建，便于逐像素对照 |
| 后端运行时 | Node.js 26（本机已有） | 与前端同语言；`node:sqlite` / `node:http` 内置 |
| 数据库 | SQLite（WAL 模式） | 零部署、单文件备份、十万级资源足够 |
| HTTP | `node:http` + 手写路由 | 零依赖；路由数量 < 40，无需框架 |
| 任务调度 | 进程内队列 + `setInterval` | 单机单进程，无需 Redis/BullMQ |
| 夸克能力 | 官方 Skill CLI（spawn） | 官方维护、鉴权稳定；不读源码、只调命令 |
| 删除能力 | 夸克网页 API（Cookie） | 官方未开放删除；独立模块隔离风险 |
| HTTP 客户端 | 全局 `fetch` | Node 18+ 内置 |

**不选 Docker / Express / ORM 的原因**：部署目标是一台 Windows 本机，越少依赖越不容易坏。所有数据在一个 `.db` 文件里，拷走即备份。

---

## 8. 配置项

优先级：环境变量 > `settings` 表 > 默认值。

| Key | 默认 | 说明 |
|---|---|---|
| `PORT` | 8787 | 服务端口 |
| `PANSOU_BASE` | `http://localhost:8888` | PanSou 地址 |
| `PANSOU_CHANNELS` | `tgsearchers7` | 频道列表，逗号分隔 |
| `PANSOU_TIMEOUT_MS` | 8000 | 单次搜索超时 |
| `SEARCH_CACHE_TTL_MIN` | 30 | 搜索缓存分钟 |
| `QUARK_CLI` | `~/.qwen/skills/quarkclouddrive/scripts/quark-drive.cjs` | CLI 路径 |
| `QUARK_COOKIE_FILE` | `./secrets/quark.cookie` | 删除用 Cookie（不进 git） |
| `DB_PATH` | `./data/app.db` | SQLite 路径 |
| `BUCKET_HOURS` | 2 | 桶时间跨度（10T 基准） |
| `BUCKETS_KEEP` | 3 | 同时保留的桶数（覆盖 6 小时） |
| `CAPACITY_WARN` | 0.70 | 告警水位 |
| `CAPACITY_STOP` | 0.85 | 停止转存水位 |
| `TRANSFER_CONCURRENCY` | 1 | 同时进行的转存数 |
| `DISPLAY_TTL_SECONDS` | 600 | 前端展示倒计时（秒） |
| `ADMIN_TOKEN` | 空 | 管理接口鉴权：空=仅本机可访问，设值后需 Bearer |

---

## 9. 安全与合规边界

| 项 | 做法 |
|---|---|
| Cookie / token | 存 `./secrets/`，`.gitignore` 排除，日志脱敏（只打印前 6 位） |
| 管理接口 | 未设 `ADMIN_TOKEN` 时仅允许 `127.0.0.1`；设了则需 `Authorization: Bearer <ADMIN_TOKEN>` |
| 删除白名单 | 只允许 `/推广中转/` 前缀，路径不符直接拒绝并告警 |
| 删除频率 | 每天 4 次，每次 1 个桶，请求间随机 2–5s |
| 失败即停 | 遇验证码/登录失效立刻暂停全部删除，不做重试轰炸 |
| 熔断 | 转存连续失败 5 次 → 该类型暂停 30 分钟 |
| 降级 | 容量/账号异常 → 前端「获取」自动改为「复制原链接」 |
| 版权投诉 | 结果页/详情页保留「侵权投诉」入口（合规缓冲） |

---

## 10. 阶段路线图

| 阶段 | 交付 | 验收 |
|---|---|---|
| **P0** | 本文档集（6 份） | 你确认签字 |
| **P1** | 前端静态站（首页/结果/弹层/动效） | 视觉对照通过，移动端正常 |
| **P2** | 后端骨架 + PanSou 接入 + 搜索缓存 | 真实关键词返回真实结果，落库可见 |
| **P3** | 转存 + 分享链路（真实夸克） | 点「获取」→ 拿到可用分享链接 |
| **P4** | 容量水位 + Cookie 删除 + 桶轮转 | 手动触发一次回收，容量下降 |
| **P5** | 推广位 + 二维码 + 埋点 | 每次获取带推广位，点击可统计 |
| **P6** | 管理接口 + 报表 + 运维脚本 | 能看到日转存量/成功率/点击 |

详见 `docs/07-roadmap.md`（P1 前补）。

---

## 11. 待你确认的 5 件事

1. 本设计是否认可（尤其"10 分钟为前端展示、后端按容量回收"这一条）
2. 搜索源频道列表（没有就先单频道 + 缓存）
3. 推广位形态：夸克官方推广口令 / 自建短链落地页 / 两者都要
4. 二维码由谁生成：后端生成 PNG，还是前端用 canvas
5. Cookie 提供方式：文件路径 / 环境变量 / 管理接口上传

---

## 12. 文档索引

| 文档 | 内容 |
|---|---|
| `docs/01-design.md` | 本文（架构与选型） |
| `docs/02-data-model.md` | SQLite 表结构、索引、数据字典 |
| `docs/03-api.md` | 前后端接口契约与错误码 |
| `docs/04-quark-provider.md` | 夸克能力矩阵、适配层、待实测项 |
| `docs/05-transfer-cleanup.md` | 转存/分享/删除状态机、容量模型、风控 |
| `docs/06-frontend-spec.md` | 页面、组件、样式变量、动效参数 |