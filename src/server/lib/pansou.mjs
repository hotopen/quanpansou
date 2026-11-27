/** PanSou 客户端（HTTP）· 支持多源聚合 */

import { config } from '../config.mjs';
import { getSetting, setSetting, deleteSetting } from '../db.mjs';

/**
 * 调用参数与源列表都存在 settings 里：
 * 优先级 settings > env > 内置默认，改完立即生效，不用重启。
 */
const S_SOURCES = 'pansou_sources';
const S_CHANNELS = 'pansou_channels';
const S_PLUGINS = 'pansou_plugins';
const S_TIMEOUT = 'pansou_timeout_ms';
const S_RETRIES = 'pansou_retries';

const LIMITS = {
  sources: { max: 10 },
  channels: { max: 50, re: /^[A-Za-z0-9_.-]{1,64}$/ },
  plugins: { max: 50, re: /^[A-Za-z0-9_.-]{1,64}$/ },
  timeout_ms: { min: 1000, max: 30_000 },
  retries: { min: 0, max: 5 },
};

function badRequest(msg) {
  const e = new Error(msg);
  e.code = 4001;
  e.publicMessage = msg;
  return e;
}

/** 逗号/空白分隔都能吃，去空去重 */
function parseList(v) {
  const arr = String(v ?? '').split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
  return [...new Set(arr)];
}

function numOr(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function newId() {
  return `src_${Math.random().toString(36).slice(2, 8)}`;
}

/* ------------------------------ 源列表 ------------------------------ */

/** 没配过源时，用环境变量里的单一地址兜底，保证老部署无感升级 */
function defaultSources() {
  return [{ id: 'default', name: '默认（环境变量）', base: config.pansouBase, enabled: true }];
}

/** 宽松归一化：只保留能用字段，非法项返回 null */
function normalizeSource(s) {
  if (!s || typeof s !== 'object') return null;
  const base = String(s.base || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return null;
  let url;
  try { url = new URL(base); } catch { return null; }
  if (!url.host) return null;
  return {
    id: String(s.id || ''),
    name: String(s.name || '').trim().slice(0, 40) || url.host,
    base,
    enabled: s.enabled !== false,
  };
}

/** 当前源列表（含 id / name / base / enabled） */
export function listSources() {
  const raw = getSetting(S_SOURCES, null);
  if (raw === null) return defaultSources();
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return defaultSources();
    const list = arr.map(normalizeSource).filter(Boolean);
    return list.length ? list : defaultSources();
  } catch {
    return defaultSources();
  }
}

/** 全量替换源列表。先校验全部，任一不合法就一条都不写。 */
export function saveSources(list) {
  if (!Array.isArray(list)) throw badRequest('源列表必须是数组');
  if (!list.length) throw badRequest('至少要保留一个源');
  if (list.length > LIMITS.sources.max) throw badRequest(`最多 ${LIMITS.sources.max} 个源`);

  const out = [];
  const seenBase = new Set();
  const seenId = new Set();

  for (const raw of list) {
    const s = normalizeSource(raw);
    if (!s) throw badRequest(`源地址不合法：${raw?.base || '(空)'}`);
    if (/^https?:\/\/[^/]*@/.test(s.base)) {
      throw badRequest('源地址不能带用户名/密码，认证请走反向代理');
    }
    if (seenBase.has(s.base)) throw badRequest(`源地址重复：${s.base}`);
    seenBase.add(s.base);

    if (!s.id || seenId.has(s.id)) s.id = newId();
    seenId.add(s.id);
    out.push(s);
  }

  setSetting(S_SOURCES, JSON.stringify(out));
  return out;
}

/** 清掉后台源列表，回到环境变量里的单一地址 */
export function resetSources() {
  deleteSetting(S_SOURCES);
  return listSources();
}

/* ------------------------------ 调用参数 ------------------------------ */

/** 当前生效的调用参数；`origin` 标出每项来自后台还是 env */
export function effectiveConfig() {
  const ch = getSetting(S_CHANNELS, null);
  const pl = getSetting(S_PLUGINS, null);
  const to = getSetting(S_TIMEOUT, null);
  const rt = getSetting(S_RETRIES, null);

  return {
    sources: listSources(),
    channels: ch === null ? config.pansouChannels : parseList(ch),
    plugins: pl === null ? config.pansouPlugins : parseList(pl),
    timeout_ms: to === null ? config.pansouTimeoutMs : numOr(to, config.pansouTimeoutMs),
    retries: rt === null ? config.pansouRetries : numOr(rt, config.pansouRetries),
    origin: {
      channels: ch === null ? 'env' : 'admin',
      plugins: pl === null ? 'env' : 'admin',
      timeout_ms: to === null ? 'env' : 'admin',
      retries: rt === null ? 'env' : 'admin',
      sources: getSetting(S_SOURCES, null) === null ? 'env' : 'admin',
    },
  };
}

/**
 * 保存调用参数（空字符串 = 用 PanSou 自带默认）。
 * 先全量校验再落库，避免半套参数写进去。
 */
export function saveConfig({ channels, plugins, timeout_ms, retries } = {}) {
  const errs = [];
  const picked = {};

  for (const [key, meta] of [['channels', LIMITS.channels], ['plugins', LIMITS.plugins]]) {
    const raw = key === 'channels' ? channels : plugins;
    if (raw === undefined) continue;
    const list = Array.isArray(raw) ? raw.map(s => String(s).trim()).filter(Boolean) : parseList(raw);
    if (list.length > meta.max) errs.push(`${key === 'channels' ? '频道' : '插件'}最多 ${meta.max} 个`);
    const bad = list.filter(s => !meta.re.test(s));
    if (bad.length) errs.push(`${key === 'channels' ? '频道' : '插件'}名不合法：${bad.slice(0, 3).join(', ')}`);
    picked[key] = list;
  }

  if (timeout_ms !== undefined) {
    const n = Number(timeout_ms);
    if (!Number.isFinite(n) || n < LIMITS.timeout_ms.min || n > LIMITS.timeout_ms.max) {
      errs.push(`超时需在 ${LIMITS.timeout_ms.min}–${LIMITS.timeout_ms.max} 毫秒之间`);
    } else picked.timeout_ms = Math.round(n);
  }
  if (retries !== undefined) {
    const n = Number(retries);
    if (!Number.isFinite(n) || n < LIMITS.retries.min || n > LIMITS.retries.max) {
      errs.push(`重试次数需在 ${LIMITS.retries.min}–${LIMITS.retries.max} 之间`);
    } else picked.retries = Math.round(n);
  }

  if (errs.length) throw badRequest(errs.join('；'));

  if (picked.channels !== undefined) setSetting(S_CHANNELS, picked.channels.join(','));
  if (picked.plugins !== undefined) setSetting(S_PLUGINS, picked.plugins.join(','));
  if (picked.timeout_ms !== undefined) setSetting(S_TIMEOUT, String(picked.timeout_ms));
  if (picked.retries !== undefined) setSetting(S_RETRIES, String(picked.retries));

  return effectiveConfig();
}

/** 清掉后台覆盖项，全部回到 env / 默认 */
export function resetConfig() {
  for (const k of [S_CHANNELS, S_PLUGINS, S_TIMEOUT, S_RETRIES]) deleteSetting(k);
  return effectiveConfig();
}

/* ------------------------------ HTTP ------------------------------ */

function timeoutSignal(ms) {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms).unref?.();
  return ctrl.signal;
}

function buildBody({ kw, cloudTypes, refresh, channels, plugins }) {
  const body = { kw, res: 'merge', src: 'all' };
  if (Array.isArray(cloudTypes) && cloudTypes.length) body.cloud_types = cloudTypes;
  if (refresh) body.refresh = true;
  if (channels.length) body.channels = channels;
  if (plugins.length) body.plugins = plugins;
  return body;
}

/** 向单个源搜索（含重试） */
async function searchOne(source, body, cfg) {
  const t0 = Date.now();
  let lastErr = null;
  const attempts = 1 + Math.max(0, cfg.retries);

  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${source.base}/api/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: timeoutSignal(cfg.timeout_ms),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const json = await res.json();
      const data = json && typeof json === 'object' && 'data' in json ? json.data : json;

      return {
        total: Number(data?.total) || 0,
        merged_by_type: (data && data.merged_by_type) || {},
        latency_ms: Date.now() - t0,
      };
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) await new Promise(r => setTimeout(r, 600));
    }
  }

  const err = new Error(lastErr?.message || '未知错误');
  err.code = 1001;
  throw err;
}

/**
 * 多源聚合搜索：并发问所有启用的源，把各源结果按网盘类型拼到一起。
 * 跨源重复不在这里处理 —— cleanMerged() 会按「类型 + 分享 ID」统一去重。
 * 单个源失败不影响整体；全部失败才抛 1001。
 */
export async function pansouSearch({ kw, cloudTypes, refresh = false, channels, plugins, sourceId } = {}) {
  const cfg = effectiveConfig();

  const targets = cfg.sources.filter(s => s.enabled && (!sourceId || s.id === sourceId));
  if (!targets.length) {
    const e = new Error(sourceId ? '指定的源不存在或已停用' : '没有启用的搜索源');
    e.code = 1001;
    e.publicMessage = '搜索服务暂时不可用，请稍后重试';
    throw e;
  }

  const body = buildBody({
    kw,
    cloudTypes,
    refresh,
    channels: Array.isArray(channels) && channels.length ? channels : cfg.channels,
    plugins: Array.isArray(plugins) && plugins.length ? plugins : cfg.plugins,
  });

  const settled = await Promise.allSettled(targets.map(s => searchOne(s, body, cfg)));

  const merged_by_type = {};
  const sources = [];
  let total = 0;

  settled.forEach((r, i) => {
    const t = targets[i];
    if (r.status === 'fulfilled') {
      const v = r.value;
      sources.push({
        id: t.id, name: t.name, base: t.base,
        ok: true, latency_ms: v.latency_ms, total: v.total,
      });
      total += v.total;
      for (const [type, list] of Object.entries(v.merged_by_type)) {
        if (!Array.isArray(list) || !list.length) continue;
        (merged_by_type[type] ||= []).push(...list);
      }
    } else {
      sources.push({
        id: t.id, name: t.name, base: t.base,
        ok: false, error: String(r.reason?.message || r.reason || '请求失败'),
      });
    }
  });

  if (!sources.some(s => s.ok)) {
    const detail = sources.map(s => `${s.name}: ${s.error}`).slice(0, 3).join('；');
    const err = new Error(`所有搜索源均不可用（${detail}）`);
    err.code = 1001;
    err.publicMessage = '搜索服务暂时不可用，请稍后重试';
    throw err;
  }

  return { total, merged_by_type, sources, upstream: { total, sources } };
}

/** 探活单个源 */
async function probeOne(source, timeoutMs) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${source.base}/api/health`, { signal: timeoutSignal(timeoutMs) });
    const json = await res.json().catch(() => null);
    return {
      ok: res.ok,
      latency_ms: Date.now() - t0,
      status: json?.status || (res.ok ? 'ok' : 'error'),
      channels: Array.isArray(json?.channels) ? json.channels : [],
      plugins: Array.isArray(json?.plugins) ? json.plugins : [],
    };
  } catch (e) {
    return { ok: false, latency_ms: Date.now() - t0, error: e.message };
  }
}

/**
 * 多源健康：顶层字段保留单源时代的形状（ok / latency_ms / channels / plugins），
 * 供 /api/health 与旧前端直接使用，明细放 sources。
 */
export async function pansouHealth() {
  const cfg = effectiveConfig();
  const targets = cfg.sources.filter(s => s.enabled);
  const timeoutMs = Math.min(2500, cfg.timeout_ms);

  if (!targets.length) {
    return { ok: false, latency_ms: 0, status: 'no_source', channels: [], plugins: [], sources: [], error: '没有启用的搜索源' };
  }

  const settled = await Promise.allSettled(targets.map(s => probeOne(s, timeoutMs)));
  const sources = targets.map((t, i) => {
    const r = settled[i];
    const v = r.status === 'fulfilled' ? r.value : { ok: false, error: String(r.reason?.message || r.reason) };
    return { id: t.id, name: t.name, base: t.base, ...v };
  });

  const alive = sources.filter(s => s.ok);
  const fastest = alive.length ? alive.reduce((a, b) => (a.latency_ms <= b.latency_ms ? a : b)) : null;

  return {
    ok: alive.length > 0,
    latency_ms: fastest ? fastest.latency_ms : 0,
    status: alive.length === sources.length ? 'ok' : alive.length ? 'partial' : 'error',
    channels: [...new Set(alive.flatMap(s => s.channels))],
    plugins: [...new Set(alive.flatMap(s => s.plugins))],
    alive: alive.length,
    total: sources.length,
    sources,
  };
}