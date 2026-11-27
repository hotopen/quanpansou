/** SQLite：连接、迁移、查询封装 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let db = null;

const MIGRATIONS = [
  {
    version: 1,
    sql: `
CREATE TABLE IF NOT EXISTS resources (
  id            INTEGER PRIMARY KEY,
  disk_type     TEXT    NOT NULL,
  source_url    TEXT    NOT NULL,
  url_norm      TEXT    NOT NULL,
  passcode      TEXT    NOT NULL DEFAULT '',
  title         TEXT    NOT NULL DEFAULT '',
  note_raw      TEXT    NOT NULL DEFAULT '',
  size_bytes    INTEGER,
  meta_json     TEXT    NOT NULL DEFAULT '{}',
  source        TEXT    NOT NULL DEFAULT '',
  published_at  TEXT,
  first_seen_at TEXT    NOT NULL,
  last_seen_at  TEXT    NOT NULL,
  hit_count     INTEGER NOT NULL DEFAULT 0,
  status        TEXT    NOT NULL DEFAULT 'active',
  UNIQUE (disk_type, url_norm)
);
CREATE INDEX IF NOT EXISTS idx_res_title ON resources(title);
CREATE INDEX IF NOT EXISTS idx_res_seen  ON resources(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_res_type  ON resources(disk_type, status);

CREATE TABLE IF NOT EXISTS accounts (
  id              INTEGER PRIMARY KEY,
  nickname        TEXT,
  quark_user_id   TEXT,
  vip_type        TEXT,
  capacity_bytes  INTEGER,
  used_bytes      INTEGER,
  vip_expire_at   TEXT,
  gifted_bytes    INTEGER NOT NULL DEFAULT 0,
  gift_expire_at  TEXT,
  quota_bytes     INTEGER,
  cookie_file     TEXT,
  health          TEXT    NOT NULL DEFAULT 'unknown',
  is_active       INTEGER NOT NULL DEFAULT 0,
  priority        INTEGER NOT NULL DEFAULT 0,
  note            TEXT,
  last_checked_at TEXT,
  last_error      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_account_active ON accounts(is_active) WHERE is_active = 1;
CREATE INDEX IF NOT EXISTS idx_account_health ON accounts(health, priority DESC);

CREATE TABLE IF NOT EXISTS buckets (
  id          INTEGER PRIMARY KEY,
  path        TEXT    NOT NULL UNIQUE,
  pdir_fid    TEXT,
  state       TEXT    NOT NULL DEFAULT 'open',
  size_bytes  INTEGER NOT NULL DEFAULT 0,
  item_count  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL,
  sealed_at   TEXT,
  cleaned_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_bucket_state ON buckets(state, created_at);

CREATE TABLE IF NOT EXISTS transfers (
  id           INTEGER PRIMARY KEY,
  resource_id  INTEGER NOT NULL REFERENCES resources(id),
  account_id   INTEGER REFERENCES accounts(id),
  bucket_id    INTEGER REFERENCES buckets(id),
  pdir_fid     TEXT,
  file_fid     TEXT,
  file_name    TEXT,
  size_bytes   INTEGER,
  state        TEXT    NOT NULL,
  stage        TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  error_code   TEXT,
  error_msg    TEXT,
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL,
  finished_at  TEXT,
  expires_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_transfer_res   ON transfers(resource_id, state);
CREATE INDEX IF NOT EXISTS idx_transfer_state ON transfers(state, created_at);
CREATE INDEX IF NOT EXISTS idx_transfer_exp   ON transfers(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_transfer_active
  ON transfers(resource_id) WHERE state IN ('pending','running','succeeded');

CREATE TABLE IF NOT EXISTS shares (
  id           INTEGER PRIMARY KEY,
  transfer_id  INTEGER NOT NULL REFERENCES transfers(id),
  account_id   INTEGER REFERENCES accounts(id),
  share_url    TEXT    NOT NULL,
  passcode     TEXT    NOT NULL DEFAULT '',
  expired_type INTEGER,
  state        TEXT    NOT NULL DEFAULT 'valid',
  created_at   TEXT    NOT NULL,
  invalid_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_share_transfer ON shares(transfer_id, state);
CREATE INDEX IF NOT EXISTS idx_share_state    ON shares(state);

CREATE TABLE IF NOT EXISTS promo_slots (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  disk_type  TEXT    NOT NULL,
  channel    TEXT,
  promo_url  TEXT    NOT NULL,
  qr_path    TEXT,
  weight     INTEGER NOT NULL DEFAULT 1,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_promo_type ON promo_slots(disk_type, enabled);

CREATE TABLE IF NOT EXISTS clicks (
  id            INTEGER PRIMARY KEY,
  resource_id   INTEGER REFERENCES resources(id),
  share_id      INTEGER REFERENCES shares(id),
  disk_type     TEXT,
  promo_slot_id INTEGER REFERENCES promo_slots(id),
  ip_hash       TEXT,
  ua_hash       TEXT,
  referer       TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clicks_time ON clicks(created_at);
CREATE INDEX IF NOT EXISTS idx_clicks_res  ON clicks(resource_id);

CREATE TABLE IF NOT EXISTS search_cache (
  kw_norm      TEXT PRIMARY KEY,
  payload_json TEXT    NOT NULL,
  total        INTEGER NOT NULL DEFAULT 0,
  fetched_at   TEXT    NOT NULL,
  expires_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cache_exp ON search_cache(expires_at);

CREATE TABLE IF NOT EXISTS cleanup_jobs (
  id            INTEGER PRIMARY KEY,
  bucket_id     INTEGER NOT NULL REFERENCES buckets(id),
  state         TEXT    NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  deleted_count INTEGER NOT NULL DEFAULT 0,
  error_msg     TEXT,
  scheduled_at  TEXT    NOT NULL,
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_cleanup_state ON cleanup_jobs(state, scheduled_at);

CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,
  ref_id      INTEGER,
  detail_json TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind, created_at);
`,
  },
  {
    version: 2,
    // 链接检测时间：结果页据此区分「未检测」与「已验证」
    sql: `ALTER TABLE resources ADD COLUMN check_at TEXT;`,
  },
  {
    version: 3,
    // 容量采样：账号探活时顺手落一条，报表画容量曲线
    sql: `
CREATE TABLE IF NOT EXISTS capacity_samples (
  id             INTEGER PRIMARY KEY,
  at             TEXT    NOT NULL,
  capacity_bytes INTEGER NOT NULL,
  used_bytes     INTEGER NOT NULL,
  ratio          REAL    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cap_at ON capacity_samples(at);
`,
  },
];

function userVersion(conn) {
  try {
    const row = conn.prepare('PRAGMA user_version').get();
    return Number(row?.user_version ?? 0);
  } catch {
    return 0;
  }
}

function migrate(conn) {
  const current = userVersion(conn);
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    conn.exec('BEGIN');
    try {
      conn.exec(m.sql);
      conn.exec(`PRAGMA user_version = ${m.version}`);
      conn.exec('COMMIT');
      console.log(`[db] migrated to v${m.version}`);
    } catch (e) {
      conn.exec('ROLLBACK');
      throw e;
    }
  }
}

export function initDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

export function getDb() {
  if (!db) throw new Error('数据库未初始化');
  return db;
}

export function closeDb() {
  if (!db) return;
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
  try { db.close(); } catch {}
  db = null;
}

/* ------------------------------- 资源 ------------------------------- */

const UPSERT_RESOURCE = `
INSERT INTO resources (
  disk_type, source_url, url_norm, passcode, title, note_raw, size_bytes,
  meta_json, source, published_at, first_seen_at, last_seen_at, hit_count, status
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active')
ON CONFLICT(disk_type, url_norm) DO UPDATE SET
  last_seen_at = excluded.last_seen_at,
  size_bytes   = COALESCE(excluded.size_bytes, resources.size_bytes),
  meta_json    = excluded.meta_json,
  title        = excluded.title,
  note_raw     = excluded.note_raw
RETURNING id;
`;

const FIND_RESOURCE = `SELECT id FROM resources WHERE disk_type = ? AND url_norm = ?`;

/** 批量写入资源，返回 id 映射（key = disk_type|url_norm） */
export function upsertResources(items) {
  const conn = getDb();
  const ids = new Map();
  const now = new Date().toISOString();
  const find = conn.prepare(FIND_RESOURCE);
  const upsert = conn.prepare(UPSERT_RESOURCE);

  conn.exec('BEGIN');
  try {
    for (const it of items) {
      const key = `${it.disk_type}|${it.url_norm}`;
      upsert.run(
        it.disk_type,
        it.source_url,
        it.url_norm,
        it.passcode || '',
        it.title || '',
        it.note_raw || '',
        it.size_bytes ?? null,
        JSON.stringify(it.meta || {}),
        it.source || '',
        it.published_at || null,
        now,
        now,
      );
      const row = find.get(it.disk_type, it.url_norm);
      if (row) ids.set(key, row.id);
    }
    conn.exec('COMMIT');
  } catch (e) {
    conn.exec('ROLLBACK');
    throw e;
  }
  return ids;
}

export function bumpHitCount(id) {
  getDb().prepare('UPDATE resources SET hit_count = hit_count + 1 WHERE id = ?').run(id);
}

export function getResource(id) {
  return getDb().prepare('SELECT * FROM resources WHERE id = ?').get(id) || null;
}

/** 批量取状态与检测时间，用于搜索结果回填 _state */
export function getResourceStates(ids) {
  const list = (Array.isArray(ids) ? ids : []).filter(n => Number.isInteger(n) && n > 0);
  if (!list.length) return new Map();
  const ph = list.map(() => '?').join(',');
  const rows = getDb().prepare(
    `SELECT id, status, check_at FROM resources WHERE id IN (${ph})`
  ).all(...list);
  return new Map(rows.map(r => [r.id, r]));
}

/** 写入检测结论：status = active | invalid | blocked */
export function setResourceCheck(id, status, at = new Date().toISOString()) {
  getDb().prepare('UPDATE resources SET status = ?, check_at = ? WHERE id = ?').run(status, at, id);
}

export function findResourceId(diskType, urlNorm) {
  const row = getDb().prepare(
    'SELECT id FROM resources WHERE disk_type = ? AND url_norm = ?'
  ).get(diskType, urlNorm);
  return row ? row.id : null;
}

/* ------------------------------- 缓存 ------------------------------- */

export function cacheGet(kwNorm) {
  const row = getDb().prepare(
    'SELECT payload_json, total, fetched_at, expires_at FROM search_cache WHERE kw_norm = ?'
  ).get(kwNorm);
  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now()) return null;
  try {
    return { payload: JSON.parse(row.payload_json), total: row.total, fetched_at: row.fetched_at };
  } catch {
    return null;
  }
}

export function cachePut(kwNorm, payload, total, ttlMin) {
  const now = new Date();
  const exp = new Date(now.getTime() + ttlMin * 60_000);
  getDb().prepare(`
    INSERT INTO search_cache (kw_norm, payload_json, total, fetched_at, expires_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(kw_norm) DO UPDATE SET
      payload_json = excluded.payload_json,
      total = excluded.total,
      fetched_at = excluded.fetched_at,
      expires_at = excluded.expires_at
  `).run(kwNorm, JSON.stringify(payload), total, now.toISOString(), exp.toISOString());
}

/** 已搜索过的关键词（用于联想） */
export function recentKeywords(prefix, limit = 8) {
  const like = `${prefix}%`;
  const rows = getDb().prepare(`
    SELECT kw_norm FROM search_cache
    WHERE kw_norm LIKE ?
    ORDER BY fetched_at DESC
    LIMIT ?
  `).all(like, limit);
  return rows.map(r => r.kw_norm);
}

/** 缓存概况：总量 / 未过期 / 已过期 / 最近若干条（后台展示用） */
export function cacheOverview(limit = 20) {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const total = Number(db.prepare('SELECT COUNT(*) AS c FROM search_cache').get()?.c || 0);
  const live = Number(
    db.prepare('SELECT COUNT(*) AS c FROM search_cache WHERE expires_at > ?').get(nowIso)?.c || 0
  );
  const recent = db.prepare(`
    SELECT kw_norm, total, fetched_at, expires_at
    FROM search_cache
    ORDER BY fetched_at DESC
    LIMIT ?
  `).all(limit);
  return { total, live, expired: total - live, recent };
}

/**
 * 清搜索缓存。onlyExpired 只删已过期的条目。
 * 返回删除条数 —— 后台要能确认「到底清了几条」。
 */
export function cachePurge({ onlyExpired = false } = {}) {
  const db = getDb();
  const r = onlyExpired
    ? db.prepare('DELETE FROM search_cache WHERE expires_at <= ?').run(new Date().toISOString())
    : db.prepare('DELETE FROM search_cache').run();
  return Number(r.changes || 0);
}

/* ------------------------------- 设置 ------------------------------- */

export function getSetting(k, def = null) {
  const row = getDb().prepare('SELECT v FROM settings WHERE k = ?').get(k);
  return row ? row.v : def;
}

export function setSetting(k, v) {
  getDb().prepare(`
    INSERT INTO settings (k, v) VALUES (?, ?)
    ON CONFLICT(k) DO UPDATE SET v = excluded.v
  `).run(k, String(v));
}

/** 删掉某个设置项（回到「未设置」，区别于值为空串） */
export function deleteSetting(k) {
  return Number(getDb().prepare('DELETE FROM settings WHERE k = ?').run(k).changes || 0);
}

/* ------------------------------- 账号 ------------------------------- */

export function getActiveAccount() {
  return getDb().prepare('SELECT * FROM accounts WHERE is_active = 1 LIMIT 1').get() || null;
}

/**
 * 单账号维护：P3 只保留一行 active 账号。
 * quota = capacity × 0.85（安全线），见 docs/05-transfer-cleanup.md §1.1
 */
export function upsertActiveAccount({ nickname, vipType, capacity, used, vipExpireAt, health, lastError }) {
  const conn = getDb();
  const now = new Date().toISOString();
  const quota = Number(capacity) > 0 ? Math.round(Number(capacity) * 0.85) : null;
  const row = getActiveAccount();

  if (row) {
    conn.prepare(`
      UPDATE accounts SET
        nickname = ?, vip_type = ?, capacity_bytes = ?, used_bytes = ?,
        vip_expire_at = ?, quota_bytes = ?, health = ?,
        last_checked_at = ?, last_error = ?
      WHERE id = ?
    `).run(
      nickname ?? row.nickname, vipType ?? row.vip_type,
      capacity ?? row.capacity_bytes, used ?? row.used_bytes,
      vipExpireAt ?? row.vip_expire_at, quota, health,
      now, lastError ?? null, row.id,
    );
    return getActiveAccount();
  }

  const r = conn.prepare(`
    INSERT INTO accounts
      (nickname, vip_type, capacity_bytes, used_bytes, vip_expire_at,
       quota_bytes, health, is_active, priority, last_checked_at, last_error)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)
  `).run(
    nickname ?? null, vipType ?? null, capacity ?? null, used ?? null,
    vipExpireAt ?? null, quota, health, now, lastError ?? null,
  );
  return conn.prepare('SELECT * FROM accounts WHERE id = ?').get(Number(r.lastInsertRowid));
}

/** 只更新已知容量，避免探活失败时把已有数值清空 */
export function touchAccountHealth(health, lastError = null) {
  getDb().prepare('UPDATE accounts SET health = ?, last_checked_at = ?, last_error = ? WHERE is_active = 1')
    .run(health, new Date().toISOString(), lastError);
}

/* ------------------------------- 桶位 ------------------------------- */

export function ensureBucket(bucketPath) {
  const conn = getDb();
  const row = conn.prepare('SELECT * FROM buckets WHERE path = ?').get(bucketPath);
  if (row) {
    // 时钟回拨等情况下可能重访已封的桶：重新打开，否则会往 sealed 桶里写入
    if (row.state !== 'open') {
      conn.prepare("UPDATE buckets SET state = 'open', cleaned_at = NULL WHERE id = ?").run(row.id);
      return conn.prepare('SELECT * FROM buckets WHERE path = ?').get(bucketPath);
    }
    return row;
  }
  conn.prepare("INSERT INTO buckets (path, state, created_at) VALUES (?, 'open', ?)")
    .run(bucketPath, new Date().toISOString());
  return conn.prepare('SELECT * FROM buckets WHERE path = ?').get(bucketPath);
}

export function getOpenBuckets() {
  return getDb().prepare("SELECT * FROM buckets WHERE state = 'open' ORDER BY created_at DESC").all();
}

/** 首次转存后回写桶目录 FID（saveas 的 to_pdir_fid），供 P4 删除模块使用 */
export function setBucketFid(id, fid) {
  if (!fid) return;
  getDb().prepare('UPDATE buckets SET pdir_fid = COALESCE(pdir_fid, ?) WHERE id = ?').run(fid, id);
}

/** 封桶：写入后不再接收新文件。删除能力未实现前只做状态流转 */
export function sealBucket(id) {
  getDb().prepare(
    "UPDATE buckets SET state = 'sealed', sealed_at = ? WHERE id = ? AND state = 'open'"
  ).run(new Date().toISOString(), id);
}

export function bucketSummary() {
  const rows = getDb().prepare('SELECT state, COUNT(*) AS c FROM buckets GROUP BY state').all();
  const out = { open: 0, sealed: 0, cleaned: 0, failed: 0 };
  for (const r of rows) out[r.state] = Number(r.c) || 0;
  return out;
}

/** 待回收的桶：只取 sealed，按封桶时间升序（最旧优先） */
export function getSealedBuckets(limit = 5) {
  return getDb().prepare(`
    SELECT * FROM buckets WHERE state = 'sealed'
    ORDER BY COALESCE(sealed_at, created_at) ASC LIMIT ?
  `).all(limit);
}

export function markBucketCleaned(id, { state = 'cleaned' } = {}) {
  getDb().prepare('UPDATE buckets SET state = ?, cleaned_at = ? WHERE id = ?')
    .run(state, new Date().toISOString(), id);
}

/**
 * 删除成功后同步下游状态。
 * 先让分享失效（避免用户拿到死链），再把任务标 deleted。
 */
export function settleBucketDeletion(bucketId) {
  const conn = getDb();
  const now = new Date().toISOString();

  conn.exec('BEGIN');
  try {
    conn.prepare(`
      UPDATE shares SET state = 'invalid', invalid_at = ?
      WHERE state = 'valid'
        AND transfer_id IN (SELECT id FROM transfers WHERE bucket_id = ?)
    `).run(now, bucketId);

    conn.prepare(`
      UPDATE transfers SET state = 'deleted', updated_at = ?
      WHERE bucket_id = ? AND state = 'succeeded'
    `).run(now, bucketId);

    conn.prepare('UPDATE buckets SET state = ?, cleaned_at = ? WHERE id = ?')
      .run('cleaned', now, bucketId);

    conn.exec('COMMIT');
  } catch (e) {
    conn.exec('ROLLBACK');
    throw e;
  }
}

/* ------------------------------- 任务 ------------------------------- */

const TRANSFER_FIELDS = new Set([
  'state', 'stage', 'attempts', 'error_code', 'error_msg',
  'bucket_id', 'pdir_fid', 'file_fid', 'file_name', 'size_bytes',
  'finished_at', 'expires_at',
]);

export function createTransfer({ resourceId, accountId = null, bucketId = null }) {
  const now = new Date().toISOString();
  const r = getDb().prepare(`
    INSERT INTO transfers (resource_id, account_id, bucket_id, state, stage, attempts, created_at, updated_at)
    VALUES (?, ?, ?, 'pending', NULL, 0, ?, ?)
  `).run(resourceId, accountId, bucketId, now, now);
  return Number(r.lastInsertRowid);
}

export function getTransfer(id) {
  return getDb().prepare('SELECT * FROM transfers WHERE id = ?').get(id) || null;
}

export function getActiveTransfer(resourceId) {
  return getDb().prepare(`
    SELECT * FROM transfers
    WHERE resource_id = ? AND state IN ('pending', 'running', 'succeeded')
    ORDER BY id DESC LIMIT 1
  `).get(resourceId) || null;
}

export function getPendingTransfer() {
  return getDb().prepare(`
    SELECT * FROM transfers WHERE state = 'pending' ORDER BY id ASC LIMIT 1
  `).get() || null;
}

export function updateTransfer(id, patch) {
  const keys = Object.keys(patch).filter(k => TRANSFER_FIELDS.has(k));
  if (!keys.length) return;
  const set = keys.map(k => `${k} = ?`).join(', ');
  const args = keys.map(k => patch[k]);
  getDb().prepare(`UPDATE transfers SET ${set}, updated_at = ? WHERE id = ?`)
    .run(...args, new Date().toISOString(), id);
}

export function bumpTransferAttempts(id) {
  getDb().prepare('UPDATE transfers SET attempts = attempts + 1, updated_at = ? WHERE id = ?')
    .run(new Date().toISOString(), id);
}

export function countTransfers() {
  const row = getDb().prepare(`
    SELECT
      SUM(CASE WHEN state = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN state = 'running' THEN 1 ELSE 0 END) AS running
    FROM transfers
  `).get();
  return { pending: Number(row?.pending || 0), running: Number(row?.running || 0) };
}

/* ------------------------------- 分享 ------------------------------- */

/** 命中缓存的前提：分享有效 + 归属账号健康 + 未过期 */
export function findValidShare(resourceId) {
  return getDb().prepare(`
    SELECT s.*
    FROM shares s
    JOIN transfers t ON t.id = s.transfer_id
    LEFT JOIN accounts a ON a.id = s.account_id
    WHERE t.resource_id = ?
      AND s.state = 'valid'
      AND (a.id IS NULL OR a.health = 'ok')
      AND (t.expires_at IS NULL OR t.expires_at > ?)
    ORDER BY s.id DESC LIMIT 1
  `).get(resourceId, new Date().toISOString()) || null;
}

export function createShare({ transferId, accountId, shareUrl, passcode = '', expiredType = 1 }) {
  const now = new Date().toISOString();
  const r = getDb().prepare(`
    INSERT INTO shares (transfer_id, account_id, share_url, passcode, expired_type, state, created_at)
    VALUES (?, ?, ?, ?, ?, 'valid', ?)
  `).run(transferId, accountId, shareUrl, passcode, expiredType, now);
  return Number(r.lastInsertRowid);
}

/* ------------------------------- 事件 ------------------------------- */

export function logEvent(kind, refId = null, detail = null) {
  getDb().prepare(
    'INSERT INTO events (kind, ref_id, detail_json, created_at) VALUES (?, ?, ?, ?)'
  ).run(kind, refId, detail ? JSON.stringify(detail) : null, new Date().toISOString());
}

/* ------------------------------- 报表（P6）------------------------------ */

export function insertCapacitySample({ capacity, used, ratio, at = new Date().toISOString() }) {
  if (!Number(capacity)) return;
  getDb().prepare(
    'INSERT INTO capacity_samples (at, capacity_bytes, used_bytes, ratio) VALUES (?, ?, ?, ?)'
  ).run(at, Number(capacity), Number(used) || 0, Number(ratio) || 0);
}

/** 只保留最近 N 天，避免采样表无限增长 */
export function pruneCapacitySamples(days = 30) {
  const cut = new Date(Date.now() - days * 86400_000).toISOString();
  getDb().prepare('DELETE FROM capacity_samples WHERE at < ?').run(cut);
}

export function capacitySeries(sinceIso, limit = 500) {
  return getDb().prepare(`
    SELECT at, capacity_bytes, used_bytes, ratio
    FROM capacity_samples WHERE at >= ?
    ORDER BY at ASC LIMIT ?
  `).all(sinceIso, limit);
}

/**
 * 按天聚合转存任务。
 * created_at 存的是 UTC ISO，date(..., 'localtime') 转成本地自然日。
 */
export function dailyTransferStats(sinceIso) {
  return getDb().prepare(`
    SELECT
      date(created_at, 'localtime') AS day,
      COUNT(*) AS created,
      SUM(CASE WHEN state = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
      SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN state IN ('succeeded','failed','deleted') THEN 1 ELSE 0 END) AS settled,
      SUM(CASE WHEN state = 'succeeded' THEN COALESCE(size_bytes, 0) ELSE 0 END) AS bytes
    FROM transfers WHERE created_at >= ?
    GROUP BY day ORDER BY day ASC
  `).all(sinceIso);
}

export function dailyClickStats(sinceIso) {
  return getDb().prepare(`
    SELECT date(created_at, 'localtime') AS day, COUNT(*) AS clicks
    FROM clicks WHERE created_at >= ?
    GROUP BY day ORDER BY day ASC
  `).all(sinceIso);
}

export function transferStateCounts() {
  const rows = getDb().prepare('SELECT state, COUNT(*) AS c FROM transfers GROUP BY state').all();
  const out = {};
  for (const r of rows) out[r.state] = Number(r.c) || 0;
  return out;
}

export function listTransfers({ state = null, offset = 0, limit = 20 } = {}) {
  const where = state ? 'WHERE t.state = ?' : '';
  const args = state ? [state] : [];
  return getDb().prepare(`
    SELECT t.id, t.resource_id, t.state, t.stage, t.attempts,
           t.error_code, t.error_msg, t.size_bytes, t.file_name,
           t.created_at, t.finished_at, t.bucket_id,
           r.title AS resource_title, r.disk_type, r.status AS resource_status,
           s.share_url, s.state AS share_state
    FROM transfers t
    LEFT JOIN resources r ON r.id = t.resource_id
    LEFT JOIN shares s ON s.transfer_id = t.id AND s.state = 'valid'
    ${where}
    ORDER BY t.id DESC LIMIT ? OFFSET ?
  `).all(...args, limit, offset);
}

export function countTransfersFiltered(state = null) {
  const row = state
    ? getDb().prepare('SELECT COUNT(*) AS c FROM transfers WHERE state = ?').get(state)
    : getDb().prepare('SELECT COUNT(*) AS c FROM transfers').get();
  return Number(row?.c || 0);
}

export function setResourceBlocked(id, blocked) {
  getDb().prepare('UPDATE resources SET status = ? WHERE id = ?')
    .run(blocked ? 'blocked' : 'active', id);
  return getDb().prepare('SELECT id, status FROM resources WHERE id = ?').get(id) || null;
}

export function shareStats() {
  const row = getDb().prepare(`
    SELECT
      SUM(CASE WHEN state = 'valid' THEN 1 ELSE 0 END) AS valid,
      SUM(CASE WHEN state = 'invalid' THEN 1 ELSE 0 END) AS invalid,
      COUNT(*) AS total
    FROM shares
  `).get();
  return {
    valid: Number(row?.valid || 0),
    invalid: Number(row?.invalid || 0),
    total: Number(row?.total || 0),
  };
}