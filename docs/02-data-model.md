# 数据模型（SQLite）

> 引擎：Node 26 内置 `node:sqlite`（`DatabaseSync`）
> 模式：WAL，`foreign_keys=ON`，`busy_timeout=5000`

---

## 1. 实体关系

```
resources ──1:N── transfers ──1:N── shares
    │                │
    │                └──N:1── buckets
    │
    └──1:N── clicks

promo_slots ──1:N── clicks

search_cache（独立）
cleanup_jobs ──N:1── buckets
accounts / settings / events（辅助）
```

设计要点：

- **resources 是唯一资源**，按 `(disk_type, url_norm)` 去重。
- **transfers 是"某次转存动作"**，同一资源被清理后可再次转存，因此是 1:N。
- **shares 是"某个分享链接"**，与 transfer 1:N（重建分享时新增一条）。
- **buckets 是回收单元**，一个桶 = 一个物理目录 = 一次删除调用。
- 用**部分唯一索引**保证「一个资源同时只有一个活跃转存」。

---

## 2. 完整 DDL

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- ---------- 资源（唯一分享链接） ----------
CREATE TABLE IF NOT EXISTS resources (
  id            INTEGER PRIMARY KEY,
  disk_type     TEXT    NOT NULL,                 -- quark/baidu/xunlei/.../magnet/ed2k
  source_url    TEXT    NOT NULL,                 -- 原始分享链接（别人的）
  url_norm      TEXT    NOT NULL,                 -- 规范化后用于去重
  passcode      TEXT    NOT NULL DEFAULT '',
  title         TEXT    NOT NULL DEFAULT '',      -- 清洗后的标题
  note_raw      TEXT    NOT NULL DEFAULT '',      -- 原始 note（含广告/标签）
  size_bytes    INTEGER,
  meta_json     TEXT    NOT NULL DEFAULT '{}',    -- 分辨率/编码/音轨/字幕/年份/集数
  source        TEXT    NOT NULL DEFAULT '',      -- tg:xxx / plugin:xxx
  published_at  TEXT,                             -- 资源发布时间（ISO）
  first_seen_at TEXT    NOT NULL,
  last_seen_at  TEXT    NOT NULL,
  hit_count     INTEGER NOT NULL DEFAULT 0,
  status        TEXT    NOT NULL DEFAULT 'active',-- active | invalid | blocked
  UNIQUE (disk_type, url_norm)
);
CREATE INDEX IF NOT EXISTS idx_res_title   ON resources(title);
CREATE INDEX IF NOT EXISTS idx_res_seen    ON resources(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_res_type    ON resources(disk_type, status);

-- ---------- 回收桶（时间分片目录） ----------
CREATE TABLE IF NOT EXISTS buckets (
  id          INTEGER PRIMARY KEY,
  path        TEXT    NOT NULL UNIQUE,            -- /推广中转/2026-11-26-12
  pdir_fid    TEXT,                               -- 夸克目录 FID
  state       TEXT    NOT NULL DEFAULT 'open',    -- open | sealed | cleaned | failed
  size_bytes  INTEGER NOT NULL DEFAULT 0,
  item_count  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL,
  sealed_at   TEXT,
  cleaned_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_bucket_state ON buckets(state, created_at);

-- ---------- 转存任务 ----------
CREATE TABLE IF NOT EXISTS transfers (
  id           INTEGER PRIMARY KEY,
  resource_id  INTEGER NOT NULL REFERENCES resources(id),
  account_id   INTEGER REFERENCES accounts(id),    -- 执行转存的账号
  bucket_id    INTEGER REFERENCES buckets(id),
  pdir_fid     TEXT,
  file_fid     TEXT,                              -- 转存后的文件/目录 FID
  file_name    TEXT,
  size_bytes   INTEGER,
  state        TEXT    NOT NULL,                  -- pending|running|succeeded|failed|deleted
  stage        TEXT,                              -- verifying|transferring|sharing|done
  attempts     INTEGER NOT NULL DEFAULT 0,
  error_code   TEXT,
  error_msg    TEXT,
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL,
  finished_at  TEXT,
  expires_at   TEXT                               -- 计划回收时间
);
CREATE INDEX IF NOT EXISTS idx_transfer_res   ON transfers(resource_id, state);
CREATE INDEX IF NOT EXISTS idx_transfer_state ON transfers(state, created_at);
CREATE INDEX IF NOT EXISTS idx_transfer_exp   ON transfers(expires_at);
-- 同一资源只允许一个"未终结"的转存
CREATE UNIQUE INDEX IF NOT EXISTS uq_transfer_active
  ON transfers(resource_id) WHERE state IN ('pending','running','succeeded');

-- ---------- 分享链接缓存 ----------
CREATE TABLE IF NOT EXISTS shares (
  id           INTEGER PRIMARY KEY,
  transfer_id  INTEGER NOT NULL REFERENCES transfers(id),
  account_id   INTEGER REFERENCES accounts(id),    -- 分享归属账号（换号后仍可服务）
  share_url    TEXT    NOT NULL,
  passcode     TEXT    NOT NULL DEFAULT '',
  expired_type INTEGER,
  state        TEXT    NOT NULL DEFAULT 'valid',  -- valid | invalid | revoked
  created_at   TEXT    NOT NULL,
  invalid_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_share_transfer ON shares(transfer_id, state);
CREATE INDEX IF NOT EXISTS idx_share_state    ON shares(state);

-- ---------- 推广位 ----------
CREATE TABLE IF NOT EXISTS promo_slots (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  disk_type  TEXT    NOT NULL,                    -- quark
  channel    TEXT,                                -- 联盟渠道标识
  promo_url  TEXT    NOT NULL,                    -- 推广口令/短链
  qr_path    TEXT,                                -- 二维码文件（本地）
  weight     INTEGER NOT NULL DEFAULT 1,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_promo_type ON promo_slots(disk_type, enabled);

-- ---------- 点击埋点 ----------
CREATE TABLE IF NOT EXISTS clicks (
  id            INTEGER PRIMARY KEY,
  resource_id   INTEGER REFERENCES resources(id),
  share_id      INTEGER REFERENCES shares(id),
  disk_type     TEXT,
  promo_slot_id INTEGER REFERENCES promo_slots(id),
  ip_hash       TEXT,                              -- sha256(ip + salt)，不存明文
  ua_hash       TEXT,
  referer       TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clicks_time ON clicks(created_at);
CREATE INDEX IF NOT EXISTS idx_clicks_res  ON clicks(resource_id);

-- ---------- 搜索缓存 ----------
CREATE TABLE IF NOT EXISTS search_cache (
  kw_norm      TEXT PRIMARY KEY,
  payload_json TEXT    NOT NULL,                   -- 已归一化的 merged_by_type
  total        INTEGER NOT NULL DEFAULT 0,
  fetched_at   TEXT    NOT NULL,
  expires_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cache_exp ON search_cache(expires_at);

-- ---------- 清理任务 ----------
CREATE TABLE IF NOT EXISTS cleanup_jobs (
  id            INTEGER PRIMARY KEY,
  bucket_id     INTEGER NOT NULL REFERENCES buckets(id),
  state         TEXT    NOT NULL,                  -- scheduled|running|done|failed|paused
  attempts      INTEGER NOT NULL DEFAULT 0,
  deleted_count INTEGER NOT NULL DEFAULT 0,
  error_msg     TEXT,
  scheduled_at  TEXT    NOT NULL,
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_cleanup_state ON cleanup_jobs(state, scheduled_at);

-- ---------- 账号（支持多号与换号） ----------
CREATE TABLE IF NOT EXISTS accounts (
  id              INTEGER PRIMARY KEY,
  nickname        TEXT,
  quark_user_id   TEXT,
  vip_type        TEXT,
  capacity_bytes  INTEGER,                          -- 服务端返回的真实总容量
  used_bytes      INTEGER,
  vip_expire_at   TEXT,
  gifted_bytes    INTEGER NOT NULL DEFAULT 0,       -- 赠送空间（26T 与标准 6T 的差额）
  gift_expire_at  TEXT,                             -- 赠送空间到期（未知则为空）
  quota_bytes     INTEGER,                          -- 本账号允许占用的上限（默认 capacity×0.85）
  cookie_file     TEXT,
  health          TEXT    NOT NULL DEFAULT 'unknown', -- ok|expired|captcha|unbound|quota_stop
  is_active       INTEGER NOT NULL DEFAULT 0,       -- 是否当前写入账号
  priority        INTEGER NOT NULL DEFAULT 0,       -- 换号时的选择优先级
  note            TEXT,
  last_checked_at TEXT,
  last_error      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_account_active ON accounts(is_active) WHERE is_active = 1;
CREATE INDEX IF NOT EXISTS idx_account_health ON accounts(health, priority DESC);

-- ---------- 配置 ----------
CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

-- ---------- 审计事件 ----------
CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,        -- transfer_ok|transfer_fail|cleanup_ok|cleanup_fail|quota_stop|login_fail
  ref_id      INTEGER,
  detail_json TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind, created_at);
```

---

## 3. 关键查询

### 3.1 取可复用的分享（不转存直接返回）

```sql
SELECT s.share_url, s.passcode, t.expires_at
FROM transfers t
JOIN shares s ON s.transfer_id = t.id AND s.state = 'valid'
WHERE t.resource_id = ? AND t.state = 'succeeded'
  AND (t.expires_at IS NULL OR t.expires_at > datetime('now'))
ORDER BY s.created_at DESC
LIMIT 1;
```

### 3.2 容量水位

```sql
SELECT
  (SELECT capacity_bytes FROM accounts ORDER BY id LIMIT 1) AS cap,
  COALESCE(SUM(size_bytes), 0)                              AS reserved,
  (SELECT used_bytes FROM accounts ORDER BY id LIMIT 1)      AS used
FROM transfers WHERE state IN ('pending','running','succeeded');
```

准入判断：

```
projected = used + size_bytes_of_pending
allow = projected / capacity < CAPACITY_STOP (0.85)
```

### 3.3 选出可回收的桶

```sql
SELECT b.*
FROM buckets b
WHERE b.state = 'sealed'
  AND NOT EXISTS (
    SELECT 1 FROM transfers t
    WHERE t.bucket_id = b.id
      AND t.state IN ('pending','running')
  )
ORDER BY b.created_at ASC
LIMIT 1;
```

### 3.4 每日统计

```sql
SELECT date(created_at) d, state, COUNT(*) n, SUM(size_bytes) bytes
FROM transfers
GROUP BY d, state
ORDER BY d DESC;
```

---

## 4. 数据保留与清理

| 表 | 保留策略 |
|---|---|
| `search_cache` | 过期 7 天后清理（每天一次） |
| `clicks` | 保留 180 天，之后按月聚合进 `stats_daily`（P6） |
| `events` | 保留 90 天 |
| `transfers` | 保留 90 天（只留状态与体积，不存文件） |
| `resources` | 永久；`status=invalid` 的 30 天后可归档 |

---

## 5. 迁移策略

- 启动时执行 `PRAGMA user_version`，从 0 开始按版本号顺序执行迁移函数。
- 迁移脚本写在 `db.mjs` 的 `MIGRATIONS` 数组里，每项 `{ version, sql }`。
- **不做 down 迁移**；磁盘备份就是回滚手段（`data/app.db` + `-wal`）。

---

## 6. 一致性保障

| 场景 | 手段 |
|---|---|
| 并发 acquire 同一资源 | `uq_transfer_active` 部分唯一索引 + `INSERT ... ON CONFLICT` |
| 转存成功但写库失败 | 先落 `transfers(state='succeeded')` 再返回；失败则任务可重试（幂等按 share_url 查重） |
| 删除成功但库未更新 | cleanup 先改 `state='running'`，删除后校验目录为空再置 `cleaned`；超时任务启动时对账 |
| WAL 膨胀 | 每小时 `PRAGMA wal_checkpoint(TRUNCATE)` |

---

## 7. 数据字典（枚举值）

| 字段 | 取值 |
|---|---|
| `resources.status` | `active` 正常 / `invalid` 已失效 / `blocked` 人工屏蔽 |
| `transfers.state` | `pending` 排队 / `running` 执行中 / `succeeded` 成功 / `failed` 失败 / `deleted` 已回收 |
| `transfers.stage` | `verifying` 验证原链 / `transferring` 转存 / `sharing` 建分享 / `done` 完成 |
| `shares.state` | `valid` 可用 / `invalid` 文件已删 / `revoked` 已撤销 |
| `buckets.state` | `open` 可写入 / `sealed` 禁止写入待回收 / `cleaned` 已清空 / `failed` 清理失败 |
| `accounts.health` | `ok` / `expired` Cookie 失效 / `captcha` 需人工验证 / `unbound` 未授权 |
| `cleanup_jobs.state` | `scheduled` / `running` / `done` / `failed` / `paused` 失败熔断 |