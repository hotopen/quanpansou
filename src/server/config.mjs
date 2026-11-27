/** 配置：环境变量 > 默认值 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(HERE, '../..');
export const PUBLIC_DIR = path.join(ROOT, 'public');

function num(key, def) {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return def;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : def;
}

function list(key, def = []) {
  const raw = process.env[key];
  if (!raw) return def;
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

export const config = {
  host: process.env.HOST || '127.0.0.1',
  port: num('PORT', 8787),

  dbPath: process.env.DB_PATH || path.join(ROOT, 'data', 'app.db'),

  pansouBase: (process.env.PANSOU_BASE || 'http://localhost:8888').replace(/\/+$/, ''),
  pansouChannels: list('PANSOU_CHANNELS', []),
  pansouPlugins: list('PANSOU_PLUGINS', []),
  pansouTimeoutMs: num('PANSOU_TIMEOUT_MS', 8000),
  pansouRetries: num('PANSOU_RETRIES', 1),

  cacheTtlMin: num('SEARCH_CACHE_TTL_MIN', 30),
  cacheMaxKwLen: 100,

  suggestLimit: num('SUGGEST_LIMIT', 8),

  rateWindowMs: 60_000,
  rateMaxSearch: num('RATE_MAX_SEARCH', 20),
  rateMaxSuggest: num('RATE_MAX_SUGGEST', 60),
  rateMaxAcquire: num('RATE_MAX_ACQUIRE', 10),
  rateMaxCheck: num('RATE_MAX_CHECK', 60),

  /* ---- 转存（P3）---- */
  bucketHours: num('BUCKET_HOURS', 2),
  bucketsKeep: num('BUCKETS_KEEP', 3),
  capacityWarnRatio: num('CAPACITY_WARN_RATIO', 0.75),
  transferMaxAttempts: num('TRANSFER_MAX_ATTEMPTS', 3),
  // 串行转存的任务间隔。生产建议 3000–8000；本地联调可设 0
  quarkMinGapMs: num('QUARK_MIN_GAP_MS', 3000),
  displayTtlSeconds: num('DISPLAY_TTL_SECONDS', 600),
  accountSyncMin: num('ACCOUNT_SYNC_MIN', 30),

  /* ---- 链接检测 ---- */
  checkTtlHours: num('CHECK_TTL_HOURS', 6),
  checkBatchMax: num('CHECK_BATCH_MAX', 5),
  checkConcurrency: num('CHECK_CONCURRENCY', 2),

  /* ---- 网页接口（删除模块）---- */
  quarkCookiePath: process.env.QUARK_COOKIE_PATH || path.join(ROOT, 'secrets', 'quark.cookie'),
  cleanupEnabled: process.env.CLEANUP_ENABLED === '1',

  /* ---- 管理后台（P6）---- */
  // 留空表示「仅本机可访问」；设置后可远程访问，需带 Authorization: Bearer <token>
  adminToken: process.env.ADMIN_TOKEN || '',

  /* ---- 部署（反向代理 / 隧道）---- */
  // 前面有 cloudflared / nginx 时才置 1；否则转发头一律不信任，防伪造 IP
  trustProxy: process.env.TRUST_PROXY === '1',
  // 经 HTTPS 访问时给后台会话 Cookie 加 Secure
  cookieSecure: process.env.COOKIE_SECURE === '1',
};

/** 启动时打印的脱敏配置 */
export function publicConfig() {
  return {
    port: config.port,
    pansouBase: config.pansouBase,
    channels: config.pansouChannels,
    dbPath: config.dbPath,
    cacheTtlMin: config.cacheTtlMin,
  };
}