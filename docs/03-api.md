# 接口契约（前端 ⇄ 后端）

> Base：`http://127.0.0.1:8787`
> 编码：`application/json; charset=utf-8`
> 鉴权：业务接口与 `/api/qr.png` 无需鉴权；`/api/admin/*` 需登录（Cookie 会话），详见 §8

---

## 0. 统一响应

```json
{ "code": 0, "msg": "ok", "data": { } }
```

- `code = 0` 表示成功；非 0 见错误码表。
- 失败时 `data` 可为 `null`，`msg` 必须是可直接展示给用户的中文。

---

## 1. 元信息

### GET /api/health

```json
{
  "code": 0,
  "data": {
    "status": "ok",
    "pansou": { "ok": true, "latency_ms": 35 },
    "quark":  { "ok": true, "health": "ok", "nickname": "示例账号", "vip": "SVIP" },
    "capacity": { "total": 28587428151296, "used": 2948781974265, "ratio": 0.103 },
    "buckets": { "open": 1, "sealed": 2, "cleaned": 0, "keep_sealed": 2, "overflow": false, "capacity_reclaimable": false },
    "queue": { "pending": 0, "running": 1 },
    "cleanup": { "last_run": "2026-11-26T12:00:00+08:00", "state": "done" }
  }
}
```

### GET /api/cloud-types

```json
{
  "code": 0,
  "data": {
    "list": [
      { "id": "quark", "name": "夸克网盘", "short_name": "夸克",
        "color": "#3a25dc", "icon_letter": "Q", "icon": "/assets/icons/quark.svg",
        "enabled": true, "transfer_enabled": true }
    ]
  }
}
```

`transfer_enabled` 表示该网盘是否走真实转存（目前仅 `quark`）。
`enabled` 表示该类型**当前是否对前台开放**（默认只有 `quark`，可在后台开关）。
顶层 `enabled` 直接给出开放列表，省得前端自己过滤。

---

## 2. 搜索

### POST /api/search

请求：

```json
{ "kw": "流浪地球2", "cloud_types": ["quark", "baidu"], "refresh": false }
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `kw` | string | 是 | 关键词，1–100 字 |
| `cloud_types` | string[] | 否 | 限定网盘类型 |
| `refresh` | boolean | 否 | 跳过缓存强制回源 |

响应：

```json
{
  "code": 0,
  "data": {
    "total": 20,
    "all_total": 43,
    "hidden_total": 23,
    "cached": false,
    "elapsed_ms": 640,
    "merged_by_type": {
      "quark": [
        {
          "id": 1024,
          "disk_type": "quark",
          "url": "https://pan.quark.cn/s/abc123def456",
          "password": "",
          "note": "流浪地球2.2023.4K.HDR.国语中字",
          "datetime": "2026-11-25T13:20:00+08:00",
          "source": "tg:tgsearchers7",
          "size_bytes": null,
          "meta": { "resolution": ["4K"], "quality": "HDR", "lang": "中英字幕" }
        }
      ]
    },
    "dropped": { "ad": 3, "duplicate": 4 }
  }
}
```

**约定**：

- `id` 是 `resources.id`，后续「获取」用它，不传 URL。
- 排序已由后端完成（状态 → 相关性 → 元数据 → 新鲜度），前端不再排序。
- `note` 已清洗（去广告、去多余符号），`meta` 已解析。
- **`total` 是「当前开放网盘类型」下的可见条数**；`all_total` 是清洗后的全量条数；
  `hidden_total = all_total - total` 是被类型开关挡掉的条数（前端空态用它解释「为什么搜不到」）。
- 没开放的类型**照样落库**，只是不下发；开放列表改了之后，历史缓存立即按新规则下发，不用清缓存。

---

## 3. 搜索联想

### GET /api/suggest?q=三

```json
{ "code": 0, "data": { "list": [{ "word": "三体 电影" }, { "word": "三体 电视剧" }] } }
```

数据来源优先级：热搜表 → 历史搜索 → PanSou 频道标题词 → 关键词补全模板。

---

## 4. 获取（转存 + 分享）

### POST /api/resource/:id/acquire

请求：

```json
{ "source": "web", "promo_slot_id": null }
```

响应（三种情形）：

**a. 命中已有缓存（最快，无需轮询）**

```json
{
  "code": 0,
  "data": {
    "mode": "cached",
    "job_id": 431,
    "share_url": "https://pan.quark.cn/s/abc123",
    "passcode": "ab12",
    "display_ttl_seconds": 600,
    "expires_at": "2026-11-27T06:00:00+08:00",
    "promo": { "url": "https://...", "qr": "/api/qr/7.png" }
  }
}
```

**b. 转存中（前端轮询）**

```json
{
  "code": 0,
  "data": {
    "mode": "job",
    "job_id": 432,
    "state": "running",
    "stage": "transferring",
    "poll_after_ms": 800
  }
}
```

**c. 降级（账号异常/容量不足/链接已失效，直接给原链接）**

```json
{
  "code": 0,
  "data": {
    "mode": "degraded",
    "reason": "capacity_stop",
    "share_url": "https://pan.quark.cn/s/abc123def456",
    "passcode": "",
    "message": "当前繁忙，已为你提供原始链接"
  }
}
```

`reason` 取值：`quota_stop` 容量超线 / `capacity` 空间不足 / `invalid_link` 链接已失效 / `share_missing` 分享丢失 / `unbound` 未授权 / `captcha` 需验证 / `bucket_error` 桶位异常。

`invalid_link` 是**已知失效**（检测过或历史失败记录），此时不排队、不调用 CLI，直接返回。

### GET /api/jobs/:id

```json
{
  "code": 0,
  "data": {
    "job_id": 432,
    "state": "succeeded",
    "stage": "done",
    "elapsed_ms": 12400,
    "share_url": "https://pan.quark.cn/s/abc123",
    "passcode": "ab12",
    "display_ttl_seconds": 600,
    "promo": { "url": "https://...", "qr": "/api/qr/7.png" }
  }
}
```

`state`：`pending | running | succeeded | failed | degraded`。

**前端进度约定**（P1.2 起）：

- `pending` = 排队，前端只在超过 1.2s 时显示「排队中，等待转存…」，不假装进入阶段
- 只有 `running` 时才用 `stage`（`verifying / transferring / sharing`）推进进度条
- 进度条在阶段区间内渐近爬升（验证 4→18%、转存 18→48%、分享 48→86%），**不预设完成度**
- 拿到 `succeeded`（含 `share_url`）才切到结果视图，不再出现「100% + 分享已就绪」的抢跑帧

失败时：

```json
{ "code": 0, "data": { "state": "failed", "reason": "share_denied", "message": "该资源暂时无法转存，请稍后重试" } }
```

---

## 5. 链接检测（可选）

### POST /api/check/links

请求（`id` 优先；无 `id` 时才用 `url` 反查资源）：

```json
{ "items": [{ "id": 1024 }, { "id": 1025, "disk_type": "quark", "url": "https://pan.quark.cn/s/xxx" }] }
```

```json
{
  "code": 0,
  "data": {
    "list": [
      { "id": 1024, "url": "https://pan.quark.cn/s/xxx", "disk_type": "quark",
        "state": "ok", "summary": "《制暴 (2024)》1 项" },
      { "id": 1025, "url": "https://pan.quark.cn/s/yyy", "disk_type": "quark",
        "state": "bad", "summary": "该分享链接已失效，换一条试试" }
    ]
  }
}
```

`state`：`ok | bad | uncertain`。每批 ≤ 5 条，超时 5s；`uncertain` 表示网络类失败，**不把资源判死**。

检测结论写回 `resources.status`（`active` / `invalid`）与 `check_at`，有效期由 `CHECK_TTL_HOURS`（默认 6h）控制。非夸克类型直接返回 `uncertain`，不发任何请求。

---

## 6. 埋点

### POST /api/track-click

```json
{ "resource_id": 1024, "share_id": 431, "promo_slot_id": 7, "action": "acquire" }
```

```json
{ "code": 0, "data": { "ok": true } }
```

`action`：`acquire` 点击获取 / `copy` 复制链接 / `open` 打开分享。

---

## 7. 二维码（已实现）

### GET /api/qr.png?data=&size=

把**公开分享链接**编码成 PNG。不需要 Cookie，不消耗转存额度。

| 参数 | 说明 |
|---|---|
| `data` | 必填，`http(s)` URL，≤512 字节；其它协议返回 `4001` |
| `size` | 目标边长像素，默认 240，夹在 64–600；实际边长取模块整数倍（可能略小） |

```
GET /api/qr.png?data=https%3A%2F%2Fpan.quark.cn%2Fs%2F0e0f8dd14403&size=300
→ 200 image/png（298×298，803 字节）
```

- 生成：`qrcode-generator`（MIT，vendored 单文件）+ 自写 PNG 编码（`node:zlib`）
- 纠错级别 M，36 字节链接落在版本 3（29×29 模块）
- 响应带 `Cache-Control: public, max-age=86400`，同一链接可长期缓存

前端在弹层里这样用：

```html
<img src="/api/qr.png?data=<encodeURIComponent(share_url)>&size=300" width="150" height="150">
```

### 推广位（P5 剩余）

`GET /api/promo/:diskType` 尚未实现，弹层暂不展示推广文案。
分享链接本身已可结算推广费，二维码扫的就是这条链接。

---

## 8. 管理接口

**鉴权规则**

| 模式 | 配置 | 访问方式 |
|---|---|---|
| 账号密码（默认） | 初始 `admin` / `admin123`，落盘 `secrets/admin.credentials` | 先登录，拿到 HttpOnly Cookie `qp_admin` |
| 自定义账号 | `ADMIN_USER` + `ADMIN_PASS` | 同上（仅首次播种，之后以文件为准） |
| 脚本免登录 | `ADMIN_TOKEN` | `Authorization: Bearer <token>` |
| 关闭登录 | `ADMIN_AUTH=off` | 仅本机（`127.0.0.1` / `::1`）可直连 |

未登录返回 HTTP 401 + `{ "code": 4003, "msg": "请先登录管理后台" }`。

**强制改密**：凭据带 `must_change: true`（初始密码）时，除
`/api/admin/session`、`/api/admin/password`、`/api/admin/logout` 外，
所有管理端点返回 401 + `{ "code": 4003, "msg": "请先修改初始密码", "data": { "must_change_password": true } }`。
后台页面此时只显示改密卡片。

**客户端 IP**：默认忽略 `X-Forwarded-For`（防伪造）。`TRUST_PROXY=1` 时优先读
`cf-connecting-ip`，否则取 XFF 的**最后一跳**。限流与 `isLocalIp` 都依赖这个值。

| 方法 | 路径 | 状态 | 说明 |
|---|---|---|---|
| GET | `/api/admin/session` | ✅ | 查询登录态（**不需要**鉴权） |
| POST | `/api/admin/login` | ✅ | 账号密码登录，下发 Cookie |
| POST | `/api/admin/logout` | ✅ | 注销当前会话 |
| POST | `/api/admin/password` | ✅ | 修改密码（改完踢掉其它会话） |
| GET | `/api/admin/stats?days=7` | ✅ | 日报 + 容量曲线 + 运行状态 |
| GET | `/api/admin/transfers?state=&page=&size=` | ✅ | 任务分页列表 |
| POST | `/api/admin/pause` | ✅ | 暂停 / 恢复转存队列 |
| POST | `/api/admin/account/sync` | ✅ | 立即重探账号并采样容量 |
| POST | `/api/admin/resources/:id/block` | ✅ | 屏蔽资源（之后 acquire 直接降级） |
| POST | `/api/admin/cleanup/run` | ✅ | 立即执行一次回收（**默认 dry-run**） |
| GET | `/api/admin/quark/status` | ✅ | 两套夸克通道的状态总览 |
| POST | `/api/admin/quark/login-token` | ✅ | 授权码登录（官方 Skill） |
| POST | `/api/admin/quark/revoke` | ✅ | 解除授权（返回解绑地址） |
| POST | `/api/admin/quark/qr/start` | ✅ | 发起扫码登录，返回二维码 |
| GET | `/api/admin/quark/qr/poll` | ✅ | 轮询扫码结果 |
| POST | `/api/admin/quark/qr/cancel` | ✅ | 取消扫码 |
| POST | `/api/admin/quark/cookie` | ✅ | 粘贴 Cookie 写入凭据文件 |
| GET | `/api/admin/pansou/status` | ✅ | 搜索源健康 + 生效参数 + 缓存概况 |
| POST | `/api/admin/pansou/sources` | ✅ | 源列表增删改（多源并发聚合） |
| POST | `/api/admin/pansou/config` | ✅ | 改频道 / 插件 / 超时 / 重试（写 settings，立即生效） |
| POST | `/api/admin/pansou/test` | ✅ | 试搜：直接回源、不读不写缓存、不落库 |
| POST | `/api/admin/pansou/cache/clear` | ✅ | 清搜索缓存（`mode=expired` / `all`） |
| GET | `/api/admin/cloud-types` | ✅ | 当前开放的网盘类型 + 全量选项 |
| POST | `/api/admin/cloud-types` | ✅ | 改开放类型（写 settings，立即生效，不用清缓存） |
| POST | `/api/admin/promo` | ⏳ | 推广位（P5 剩余） |

### 夸克账号接入：两套通道

代码里确实有两条独立的鉴权路径，能力不重叠：

| 通道 | 凭据 | 能力 | 代码 |
|---|---|---|---|
| **A · 官方 Skill** | `login --token <code>` 落盘的 OAuth 授权 | 转存 `saveas`、创建分享 `share`、列目录、分享详情 | `lib/quark.mjs` + `lib/quark-auth.mjs` |
| **B · 网页 Cookie** | `__pus` / `__puus` 等 | 列目录、递归统计、**删除**（官方 Skill 没有删除能力） | `lib/quark-web.mjs` |

通道 A 没有删除能力，通道 B 不能转存 —— 这是当初设计删除模块单独隔离的原因。

#### GET /api/admin/quark/status

```json
{
  "skill": {
    "available": true, "bound": true, "health": "ok",
    "nickname": "示例账号", "vip": "SVIP",
    "vip_expire_at": "2026-12-01T16:00:00.000Z",
    "auth_guide": {
      "app_path": "夸克网盘 App → 我的 → 登录授权管理 → 其他AI助手授权",
      "ttl_min": 10,
      "steps": ["…"],
      "note": "过期需回到 App 重新获取；提交成功后授权长期保持，不需要重复登录。"
    }
  },
  "web": {
    "loaded": true, "keys": ["__pus", "__puus", "__kp", "__uid"],
    "has_pus": true, "has_puus": true,
    "error": null,
    "qr_available": true,
    "qr_session": { "active": false }
  },
  "cleanup_enabled": false
}
```

#### POST /api/admin/quark/login-token

```json
{ "token": "CAC-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
```

- 授权码**只能在「夸克网盘 App → 我的 → 登录授权管理 → 其他AI助手授权」里手动获取**，
  **有效期约 10 分钟**
- 不要把 `https://pan.quark.cn/account/authorize` 直接给用户当入口：那个地址需要 CLI
  的本地 OAuth 回调服务配合才会带出 `code`，单独在浏览器打开拿不到授权码
- 走官方 CLI `login --token`，成功后授权**长期保持**
- 实测耗时约 1.7s，返回 `status: install_confirmed`
- 成功后会立即重探账号，返回里带 `account: { ok, nickname, vip, capacity, used }`
- 授权码无效/过期 → `4001 授权码无效或已过期，请重新获取`
- 账号仍有效时重复登录 → `-118 当前账号授权仍然有效，如需换号请先解除授权`

#### POST /api/admin/quark/revoke

调用官方 `unauthorize`，返回 `{ revokeUrl }`。该地址必须在**夸克网盘独立端 App** 内打开，普通浏览器无效。

#### 扫码登录（通道 B）

```
POST /api/admin/quark/qr/start   → { ok: true, qr: "data:image/png;base64,..." }
GET  /api/admin/quark/qr/poll    → { ok: false, state: "waiting" }
                                 → { ok: true, state: "success", keys: [...] }
POST /api/admin/quark/qr/cancel  → { ok: true }
```

实现方式：无头 Chromium 打开 `pan.quark.cn` 首页（登录面板自带二维码）→ 定位 canvas 并确认真的画了内容（读 `getImageData` 数暗像素，避免截到空白）→ 只截二维码那一块 → 前端展示 → 轮询 `Network.getAllCookies`，出现 `__pus` + `__puus` 即成功 → 写 `secrets/quark.cookie` 并热加载进 `quark-web.mjs`。

- 二维码有效期 5 分钟，过期自动清理浏览器进程
- 单例：同时只允许一个扫码会话
- 轮询时二维码未变化则不重复回传图片（避免每秒几十 KB）
- 依赖本机 Chromium / Chrome；`qr_available: false` 时前端禁用按钮
- 实测：发起耗时 **2.4s**，返回二维码约 45KB

#### POST /api/admin/quark/cookie

```json
{ "cookie": "__pus=xxx; __puus=yyy; __kp=zzz" }
```

- 必须同时包含 `__pus` 和 `__puus`，否则 `4001`
- 兼容整段粘贴：换行和分号都会归一成 `k=v; k=v`
- 写 `secrets/quark.cookie`（`0600`），写完立即热加载
- 响应只返回键名，**永不回显 Cookie 值**

### POST /api/admin/login（已实现）

```json
{ "user": "admin", "pass": "******" }
```

成功 → `Set-Cookie: qp_admin=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`，
响应 `{ "ok": true, "user": "admin", "must_change_password": false }`。
`COOKIE_SECURE=1` 时 Cookie 额外带 `Secure`。

- 失败统一返回 `4003 账号或密码错误`（不区分账号错还是密码错）
- 单 IP 5 次/分钟，超限 `2006`
- 会话存在内存，**服务重启后需重新登录**
- 密码用 SHA-256 + `timingSafeEqual` 比较，不落日志

### POST /api/admin/password（已实现）

```json
{ "old": "admin123", "next": "新的强密码" }
```

成功 → `{ "ok": true, "user": "admin" }`，同时清除 `must_change` 标记、踢掉其它设备会话（当前会话保留）。

约束：≥8 位、非纯数字、不能等于初始密码、不能与当前密码相同。违反返回 `4001` + 具体原因。
单 IP 10 次/分钟。

### GET /api/admin/session（已实现）

```json
{ "authed": true, "user": "admin", "auth_disabled": false, "must_change_password": false }
```

未登录时 `authed: false`；`ADMIN_AUTH=off` 时 `auth_disabled: true`。

### GET /api/admin/stats（已实现）

`days` 取 1–90，默认 7。日期按**本地自然日**聚合（SQLite `date(...,'localtime')`）。

```json
{
  "code": 0,
  "data": {
    "days": 7,
    "range": { "from": "2026-11-20", "to": "2026-11-26" },
    "daily": [
      { "day": "2026-11-26", "created": 5, "succeeded": 2, "failed": 3,
        "settled": 5, "bytes": 0, "clicks": 0, "success_rate": 0.4 }
    ],
    "totals": { "created": 5, "succeeded": 2, "failed": 3, "settled": 5,
                "bytes": 0, "clicks": 0, "success_rate": 0.4 },
    "resources": 53,
    "shares": { "valid": 2, "invalid": 0, "total": 2 },
    "states": { "succeeded": 2, "failed": 3 },
    "capacity": {
      "current": { "capacity": 28587428151296, "used": 2966620992021,
                   "quota": 24299313928602, "ratio": 0.1038, "state": "normal" },
      "series": [{ "at": "2026-11-26T13:27:50.570Z", "ratio": 0.1038,
                   "used": 2966620992021, "capacity": 28587428151296 }]
    },
    "account": { "nickname": "示例账号", "vip": "SVIP", "health": "ok",
                 "vip_expire_at": "2026-12-01T16:00:00.000Z" },
    "buckets": { "open": 1, "sealed": 0, "overflow": false },
    "queue": { "pending": 0, "running": 0, "paused": null },
    "pansou": { "ok": true, "latency_ms": 2, "channels": ["tgsearchers7"] },
    "cookie": { "loaded": true, "keys": ["__pus", "__puus", "__kp", "__uid"] },
    "cleanup_enabled": false
  }
}
```

- `success_rate` 只在有结论的任务上计算（`success + failed` 为分母）；无结论返回 `null`，不造假 0%
- `capacity.series` 由 `syncAccount()` 每 30 分钟写一条（`capacity_samples`，保留 30 天），少于 2 点时前端显示「采样中」

### GET /api/admin/transfers（已实现）

```json
{ "code": 0, "data": {
  "page": 1, "size": 20, "pages": 1, "total": 5, "state": null,
  "list": [{
    "id": 5, "resource_id": 25, "state": "succeeded", "stage": "done",
    "attempts": 1, "size_bytes": null, "resource_title": "制暴 (2024)",
    "disk_type": "quark", "share_url": "https://pan.quark.cn/s/...",
    "share_state": "valid", "created_at": "2026-11-26T12:31:00.000Z"
  }]
}}
```

`state` 可选：`pending | running | succeeded | failed | deleted`；`size` 上限 200。

### POST /api/admin/pause（已实现）

```json
{ "paused": true, "minutes": 60, "reason": "manual" }
```

- 暂停写入 `settings`，重启后仍生效；恢复会立刻把积压任务推起来
- 响应：`{ "paused": true, "reason": "manual", "remain_ms": 3600000, "queue": {...} }`

### POST /api/admin/resources/:id/block（已实现）

```json
{ "blocked": true }
```

把 `resources.status` 置为 `blocked`，之后 `acquire` 直接返回原链接。`blocked:false` 可恢复。

### POST /api/admin/cleanup/run（已实现）

仅允许 `127.0.0.1` 调用。**默认 dry-run**，不传 `dry:false` 不会删任何文件。

```json
{ "path": "/推广中转/2026-11-26-20", "dry": true }
```

- 不传 `path` → 取数据库里最旧的 `sealed` 桶（最多 3 个）
- `dry:false` 需要服务端 `CLEANUP_ENABLED=1`，否则返回 `2003`
- `dry:false` 还必须在请求体里带 `{ "confirm": "DELETE" }`，否则返回 `4001`
  （先查 confirm 再查开关，避免开关一开就绕过二次确认）

权限：本机直连、已登录会话、`Bearer ADMIN_TOKEN` 三者任一即可
（`ADMIN_AUTH=off` 时 `checkAdminAuth` 自身就要求本机 IP）。

```json
{
  "code": 0,
  "data": {
    "dryRun": true,
    "list": [{
      "path": "/推广中转/2026-11-26-20",
      "exists": true,
      "itemCount": 2,
      "names": ["TO.提｜欧ATM-26D", "制暴 (2024)"],
      "files": 20,
      "bytes": 17839017756,
      "wouldDelete": 2
    }]
  }
}
```

失败时该项返回 `{ error: "..." }` 并**停止处理后续桶**。

### 搜索源 PanSou（已实现）

PanSou 是独立进程（默认 `http://localhost:8888`），本服务**不启停它**，
只管理「怎么调用它」。调用参数存 `settings` 表，优先级高于环境变量，改完立即生效、重启不丢。

#### GET /api/admin/pansou/status

每次调用都实时探活所有**启用**的源（`/api/health`，硬超时 2.5s），「重新探活」就是再调一次本接口。

```json
{
  "config": {
    "sources": [
      { "id": "default", "name": "本机", "base": "http://localhost:8888", "enabled": true },
      { "id": "src_kq915c", "name": "VPS", "base": "https://pansou.example.com", "enabled": false }
    ],
    "channels": [], "plugins": [], "timeout_ms": 8000, "retries": 1,
    "origin": {
      "channels": "env", "plugins": "env", "timeout_ms": "env",
      "retries": "env", "sources": "admin"
    }
  },
  "health": {
    "ok": true, "latency_ms": 3, "status": "partial",
    "channels": ["tgsearchers7"], "plugins": [],
    "alive": 1, "total": 2,
    "sources": [
      { "id": "default", "name": "本机", "base": "http://localhost:8888",
        "ok": true, "latency_ms": 3, "status": "ok", "channels": ["tgsearchers7"], "plugins": [] },
      { "id": "src_kq915c", "name": "VPS", "base": "https://pansou.example.com",
        "ok": false, "latency_ms": 2500, "error": "fetch failed" }
    ]
  },
  "cache": { "total": 23, "live": 2, "expired": 21, "ttl_min": 30, "max_kw_len": 100, "recent": [...] }
}
```

- `origin` 标出每项参数的来源：`admin` = 后台设置，`env` = 环境变量/默认
- `health.status`：`ok` 全部可用 / `partial` 部分可用 / `error` 全挂
- `health.alive / health.total` 只统计**启用**的源；`channels` / `plugins` 是各源自报值的并集去重
- `config.channels` 为空数组表示「不传，用 PanSou 自带默认」

#### POST /api/admin/pansou/sources

全量替换源列表。**多个源按并发聚合使用**：所有启用的源同时查询，结果按「网盘类型 + 分享 ID」合并去重，单个源失败不影响整体。

```json
{
  "sources": [
    { "id": "default", "name": "本机", "base": "http://localhost:8888", "enabled": true },
    { "id": "", "name": "VPS", "base": "https://pansou.example.com", "enabled": true }
  ]
}
```

- 最多 10 个源；`base` 只接受 `http://` / `https://`
- `enabled: false` = 停用：不参与搜索也不参与探活，但配置保留（与删除的区别就在这里）
- 不允许带用户名/密码（`http://user:pass@...`），认证请走反向代理
- 同一 `base`（去掉结尾 `/` 后比较）只能出现一次
- 空数组 → `4001 至少要保留一个源`
- `id` 留空自动生成（`src_xxxxxx`）；提交已有 `id` 视为修改该源
- 任一不合法 → `4001`，**一条都不写**
- `{ "reset": true }` 清掉后台源列表，回到环境变量里的单一地址

为什么可以配任意地址：PanSou 是独立进程，除了跑在本机，也可以 Docker 部署在别的机器上（含公网 VPS）。
本服务不启停它，只按地址调用 —— 所以「换源」就等于「换一个 HTTP 端点」。

#### POST /api/admin/pansou/config

```json
{ "channels": "tgsearchers7,xxx", "plugins": "", "timeout_ms": 8000, "retries": 1 }
```

- 频道 / 插件：逗号（中英文均可）或空白分隔，最多 50 个，字符限 `[A-Za-z0-9_.-]`
- **所有源共用这套参数**（每个源的频道/插件能力可能不同，配错时该源会返回 0 条，靠试搜排查）
- `timeout_ms` 1000–30000；`retries` 0–5
- 任一不合法 → `4001`，且**一条都不写**（先全量校验再落库）
- `{ "reset": true }` 清掉全部后台覆盖项，回到 env / 默认

#### POST /api/admin/pansou/test

试搜。直接回源（`refresh: true`），**不读缓存、不写缓存、不落库** —— 只用来判断「这个词搜不搜得到」。

```json
{ "kw": "2024" }
```

```json
{
  "kw": "2024",
  "upstream_total": 86,
  "upstream_by_type": { "quark": 40, "baidu": 14, "uc": 10, "aliyun": 10, "xunlei": 4, "magnet": 4, "pikpak": 4 },
  "total": 43,
  "by_type": { "quark": 20, "...": 0 },
  "dropped": { "ad": 0, "duplicate": 43 },
  "upstream_ms": 702,
  "elapsed_ms": 703,
  "sources": [
    { "id": "default", "name": "本机", "base": "http://localhost:8888", "ok": true, "total": 43, "latency_ms": 564 },
    { "id": "src_zzz", "name": "宕机源", "base": "http://127.0.0.1:9999", "ok": false, "error": "fetch failed" }
  ],
  "config": { "...": "本次实际使用的参数" },
  "samples": [{ "disk_type": "quark", "title": "...", "url": "...", "passcode": "" }]
}
```

`upstream_*` 是**多源相加**的原始返回，`total` / `by_type` 是走完 `cleanMerged()`（广告过滤 + 跨源去重）之后的结果。
两者差额就是广告与重复的量 —— 上例 86 → 43 说明两个源收录完全重叠，此时加源没收益。

> 试搜**不受「开放网盘类型」限制**，永远返回全量 —— 它就是用来评估「要是开放这个类型能多多少」的。

### 开放网盘类型（已实现）

站点默认只对前台开放**夸克**，其余类型仍会落库，只是不下发。

#### GET /api/admin/cloud-types

```json
{
  "enabled": ["quark"],
  "options": [
    { "id": "quark", "name": "夸克网盘", "short": "夸克", "color": "#3a25dc" },
    { "id": "baidu", "name": "百度网盘", "short": "百度", "color": "#05a7ff" }
  ]
}
```

#### POST /api/admin/cloud-types

```json
{ "types": ["quark", "baidu"] }
```

- 未知类型 → `4001 不认识的网盘类型：xxx`
- 空数组 → `4001`（否则搜索永远是空的）
- 默认值（未设置过 / `{ "reset": true }`）是 `["quark"]`

**为什么开关能即时生效**：搜索缓存里存的是**全量**结果，每次下发时才按开放列表裁剪。
所以打开一个类型后，之前缓存过的关键词立刻就能看到新类型，不需要清缓存；
没开放的类型也一直在库里，随时可以打开。

#### POST /api/admin/pansou/cache/clear

```json
{ "mode": "expired" }
```

- `mode=expired`（默认）：只删 `expires_at` 已过的行
- `mode=all`：全清，之后每个关键词都要重新回源

返回 `{ "mode": "expired", "removed": 21, "cache": { ...最新概况 } }`。

> 注意：`cacheGet` 命中失败时**不删除**过期行，过期条目会一直堆着，
> 所以这个接口不是可有可无的清理工具，而是常规维护动作。

`/api/admin/cookie` 请求体：

```json
{ "cookie": "__pus=...; __puus=..." }
```

响应只返回 `{ "ok": true, "health": "ok" }`，**永不回显 Cookie**。

---

## 9. 错误码

| code | 含义 | 前端处理 |
|---|---|---|
| `0` | 成功 | — |
| `1001` | 搜索源不可用 | 提示「搜索服务繁忙」，展示缓存结果 |
| `1002` | 关键词为空/超长 | 输入框高亮 |
| `2001` | 资源不存在 | 提示并刷新列表 |
| `2002` | 转存失败 | 弹层展示失败原因 + 重试按钮 |
| `2003` | 容量不足 | 自动降级为原链接 |
| `2004` | 账号未授权 | 提示运维处理（不在前端暴露登录） |
| `2005` | 链接已失效 | 标记资源 `invalid`，引导换一条 |
| `2006` | 触发频控 | 返回 `retry_after_ms`，前端排队 |
| `3001` | 无可用推广位 | 仍返回分享链接，`promo=null` |
| `4001` | 参数错误 | 提示 |
| `5000` | 内部错误 | 提示「请稍后重试」，记录 `events` |

---

## 10. 限流

| 接口 | 限制 |
|---|---|
| `/api/search` | 单 IP 20 次/分钟 |
| `/api/resource/:id/acquire` | 单 IP 10 次/分钟；全局并发 1 |
| `/api/check/links` | 单 IP 60 次/分钟 |
| `/api/admin/*` | 60 次/分钟 |

超限返回 `code=2006`，`data.retry_after_ms`。

---

## 11. 前端调用时序

```
搜索：
  input(debounce 150ms) → GET /api/suggest
  submit → POST /api/search → render tabs + list
    结果渲染 350ms 后 → POST /api/check/links（当前 Tab 前 5 条，逐条标「检测中」→「有效/失效」）
    切 Tab 同样触发；本会话已检测过的 id 不重复请求

获取：
  click「获取」
    → POST /api/resource/:id/acquire
       ├ mode=cached   → 直接展示弹层（链接/提取码/二维码/倒计时）
       ├ mode=degraded → 展示原链接 + 温和提示（失效链接在这里就结束，不排队）
       └ mode=job      → 展示三阶段进度 → 轮询 GET /api/jobs/:id (800ms)
    → 成功后 POST /api/track-click

倒计时：
  前端从 display_ttl_seconds 开始倒数，仅影响展示；
  到期后按钮变为「重新获取」，再次 acquire（可能命中缓存）
```