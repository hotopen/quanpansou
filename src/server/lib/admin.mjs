/**
 * 管理后台聚合（P6）
 * 纯函数集中在这里，方便 node --test 直接覆盖日期补齐、成功率、分页。
 */

const pad = n => String(n).padStart(2, '0');

/** 本地自然日 YYYY-MM-DD（与 SQLite date(..., 'localtime') 对齐） */
export function localDay(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 天数统一收敛到 1–90；非数字视为默认 7 */
function clampDays(days, def = 7) {
  const n = Number(days);
  return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), 1), 90) : def;
}

/** 近 N 天（含今天）的日期数组，升序 */
export function dayRange(days = 7, now = new Date()) {
  const n = clampDays(days);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(localDay(new Date(now.getTime() - i * 86400_000)));
  }
  return out;
}

export function sinceIso(days = 7, now = new Date()) {
  const n = clampDays(days);
  // 多回退一天，覆盖本地日边界与 UTC 的时差
  return new Date(now.getTime() - (n * 86400_000) - 86400_000).toISOString();
}

/** 成功率：只算已有结论的任务，deleted 不算失败 */
export function successRate(succeeded, failed) {
  const denom = Number(succeeded || 0) + Number(failed || 0);
  if (!denom) return null;
  return Number((Number(succeeded) / denom).toFixed(4));
}

/**
 * 把按天聚合的原始行补齐成连续日期序列。
 * 缺数据的日期补 0，避免前端折线断档。
 */
export function fillDays(transferRows = [], clickRows = [], days = 7, now = new Date()) {
  const tMap = new Map();
  for (const r of transferRows) {
    tMap.set(String(r.day), {
      created: Number(r.created) || 0,
      succeeded: Number(r.succeeded) || 0,
      failed: Number(r.failed) || 0,
      settled: Number(r.settled) || 0,
      bytes: Number(r.bytes) || 0,
    });
  }
  const cMap = new Map();
  for (const r of clickRows) cMap.set(String(r.day), Number(r.clicks) || 0);

  return dayRange(days, now).map(day => {
    const t = tMap.get(day) || { created: 0, succeeded: 0, failed: 0, settled: 0, bytes: 0 };
    return {
      day,
      ...t,
      clicks: cMap.get(day) || 0,
      success_rate: successRate(t.succeeded, t.failed),
    };
  });
}

export function sumDaily(daily = []) {
  const total = { created: 0, succeeded: 0, failed: 0, settled: 0, bytes: 0, clicks: 0 };
  for (const d of daily) {
    for (const k of Object.keys(total)) total[k] += Number(d[k]) || 0;
  }
  return { ...total, success_rate: successRate(total.succeeded, total.failed) };
}

/** 页码 → SQL 偏移；size 上限 200 */
export function paginate({ page = 1, size = 20, total = 0 } = {}) {
  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(Math.max(Number(size) || 20, 1), 200);
  return {
    page: p,
    size: s,
    offset: (p - 1) * s,
    pages: Math.max(1, Math.ceil(Number(total) / s)),
  };
}