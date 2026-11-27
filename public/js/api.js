/**
 * 数据访问层
 * - 默认 auto：探测 /api/health，可用走真实后端，否则回退 mock
 * - ?mock=1 强制 mock，?mock=0 强制 server
 * 对外签名与 docs/03-api.md 一致，P3 接转存时只改 acquire。
 */

import { CLOUD_TYPES } from './icons.js';
import { buildMockMerged, SUGGEST_WORDS } from './mock-data.js';
import { normalizeUrl, dedupKey, parseMeta, scoreLink, getHistory } from './util.js';

// 浏览器里读 ?mock=；Node 侧（smoke.mjs 等）没有 location，退化为 auto
const params = typeof location !== 'undefined'
  ? new URLSearchParams(location.search)
  : new URLSearchParams();
export const MODE = params.get('mock') === '1' ? 'mock' : params.get('mock') === '0' ? 'server' : 'auto';

let probePromise = null;

async function probe() {
  if (MODE !== 'auto') return MODE;
  if (probePromise) return probePromise;
  probePromise = (async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch('/api/health', { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) return 'mock';
      const json = await res.json();
      return json?.code === 0 ? 'server' : 'mock';
    } catch {
      return 'mock';
    }
  })();
  return probePromise;
}

export async function backendMode() {
  return probe();
}

/* -------------------------------- server -------------------------------- */

async function serverSearch({ kw, cloud_types }) {
  const res = await fetch('/api/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ kw, cloud_types }),
  });
  if (!res.ok) {
    const err = new Error(`搜索失败 (HTTP ${res.status})`);
    err.code = 1001;
    throw err;
  }
  const json = await res.json();
  if (json.code !== 0) {
    const err = new Error(json.msg || '搜索失败');
    err.code = json.code;
    throw err;
  }
  return json.data;
}

async function serverSuggest(q) {
  const res = await fetch(`/api/suggest?q=${encodeURIComponent(q)}`);
  if (!res.ok) return [];
  const json = await res.json().catch(() => null);
  return json?.data?.list || [];
}

/* -------------------------------- mock -------------------------------- */

const AD_RE = new RegExp([
  '\\d+T免费资源', '\\d+T资源', '免费资源大?合集', '资源大合集', '流量变现',
  '加\\s*(VX|vx|微信|QQ|扣扣|群)\\s*[:：]?\\s*[0-9A-Za-z]',
  '进群.{0,6}资源', '资源.{0,4}进群', '网盘搜索.{0,4}(小程序|神器)',
  '关注.{0,4}公众号', '扫码.{0,6}(资源|获取|观看)', '资源违规', '涉嫌违规',
  '两分钟.{0,4}删除', '请勿相信.{0,6}第三方', '第三方.{0,6}广告',
  '保存到(自己|您).{0,4}网盘', '资源全部来自第三方',
].join('|'));

const STATE_ORDER = { ok: 0, checking: 1, pending: 2, uncertain: 3, bad: 4 };

const delay = ms => new Promise(r => setTimeout(r, ms));

function hashHex(str, len = 12) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    h1 ^= str.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ str.charCodeAt(i), 0x85ebca6b);
  }
  const s = (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  return s.slice(0, len);
}

async function mockSearch({ kw, cloud_types } = {}) {
  const k = String(kw || '').trim();
  if (!k) throw new Error('请输入搜索关键词');

  const started = performance.now();
  await delay(520 + Math.random() * 360);

  if (/^error$/i.test(k) || /报错测试/.test(k)) {
    throw new Error('搜索服务暂时不可用，请稍后重试');
  }

  const wantEmpty = /^(empty|无结果|zzzz)$/i.test(k);
  const raw = wantEmpty ? [] : buildMockMerged(k);

  let droppedAd = 0;
  let droppedDup = 0;
  const seen = new Set();
  const merged = {};

  raw.forEach((link, idx) => {
    if (AD_RE.test(String(link.note || ''))) { droppedAd++; return; }
    const norm = normalizeUrl(link.url);
    const key = `${link.disk_type}|${dedupKey(link.url)}`;
    if (seen.has(key)) { droppedDup++; return; }
    seen.add(key);

    if (cloud_types && cloud_types.length && !cloud_types.includes(link.disk_type)) return;

    const meta = parseMeta(link.note);
    const state = link._expired
      ? 'bad'
      : idx % 29 === 0 ? 'bad'
      : idx % 17 === 0 ? 'uncertain'
      : 'ok';

    const item = {
      id: idx + 1,
      disk_type: link.disk_type,
      url: norm,
      password: link.password || '',
      note: String(link.note || '').replace(/\s+/g, ' ').trim(),
      datetime: link.datetime || '',
      source: link.source || '',
      size_bytes: link.size_bytes || 0,
      meta,
      _state: state,
    };
    item._score = scoreLink(item, k, meta);

    (merged[item.disk_type] = merged[item.disk_type] || []).push(item);
  });

  let total = 0;
  for (const type of Object.keys(merged)) {
    merged[type].sort((a, b) => {
      const so = (STATE_ORDER[a._state] ?? 9) - (STATE_ORDER[b._state] ?? 9);
      if (so !== 0) return so;
      return (b._score || 0) - (a._score || 0);
    });
    total += merged[type].length;
  }

  return {
    total,
    merged_by_type: merged,
    dropped: { ad: droppedAd, duplicate: droppedDup },
    cached: false,
    elapsed_ms: Math.round(performance.now() - started),
  };
}

/* -------------------------------- 对外 -------------------------------- */

export async function search(opts = {}) {
  const m = await probe();
  if (m === 'server') {
    try {
      return await serverSearch(opts);
    } catch (e) {
      // 后端搜索源不可用时，若原本是 auto，降级到 mock，保证页面仍可演示
      if (MODE === 'auto' && e.code === 1001) {
        console.warn('[api] 后端搜索源不可用，降级为演示数据');
        return mockSearch(opts);
      }
      throw e;
    }
  }
  return mockSearch(opts);
}

export async function suggest(q) {
  const m = await probe();
  if (m === 'server') {
    try {
      const list = await serverSuggest(q);
      if (list.length) return list;
    } catch {}
  }

  const k = String(q || '').trim().toLowerCase();
  if (!k) return [];
  await delay(120);

  const out = [];
  for (const w of SUGGEST_WORDS) {
    if (w.toLowerCase().includes(k) && !out.includes(w)) out.push(w);
    if (out.length >= 8) break;
  }
  if (!out.length) {
    for (const w of getHistory()) {
      if (w.toLowerCase().includes(k) && !out.includes(w)) out.push(w);
      if (out.length >= 8) break;
    }
  }
  if (!out.length) out.push(k, `${k} 4K`, `${k} 全集`);
  return out.map(word => ({ word }));
}

/* -------------------------------- acquire -------------------------------- */

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(json?.msg || `请求失败 (HTTP ${res.status})`);
    err.code = json?.code || 5000;
    throw err;
  }
  if (json?.code !== 0) {
    const err = new Error(json?.msg || '请求失败');
    err.code = json?.code;
    throw err;
  }
  return json.data;
}

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(json?.msg || `请求失败 (HTTP ${res.status})`);
    err.code = json?.code || 5000;
    throw err;
  }
  if (json?.code !== 0) {
    const err = new Error(json?.msg || '请求失败');
    err.code = json?.code;
    throw err;
  }
  return json.data;
}

const STAGE_LABEL = { verifying: 0, transferring: 1, sharing: 2, done: 3 };

/**
 * 轮询任务到终态。onStage(stageIndex, { queued }) 用于驱动弹层进度。
 * queued 表示还在排队，此时前端不该假装「正在转存」。
 */
async function pollJob(jobId, onStage) {
  const deadline = Date.now() + 3 * 60_000;
  let job = null;

  while (Date.now() < deadline) {
    await delay(800);
    job = await getJson(`/api/jobs/${jobId}`);

    if (job.state === 'pending') {
      onStage?.(0, { queued: true });
    } else if (job.state === 'running') {
      const s = STAGE_LABEL[job.stage];
      onStage?.(typeof s === 'number' ? s : 0, { queued: false });
    }

    if (job.state === 'succeeded' || job.state === 'failed' || job.state === 'degraded') {
      return job;
    }
  }
  throw new Error('转存耗时过长，请稍后重试');
}

async function serverAcquire(link, onStage) {
  if (!link?.id) throw new Error('资源不存在');
  if (link.disk_type === 'magnet' || link.disk_type === 'ed2k') {
    return {
      mode: 'direct',
      share_url: link.url,
      passcode: link.password || '',
      display_ttl_seconds: 600,
    };
  }

  const first = await postJson(`/api/resource/${link.id}/acquire`, { source: 'web' });

  if (first.mode !== 'job') return first;

  if (first.state === 'pending') onStage?.(0, { queued: true });
  else onStage?.(STAGE_LABEL[first.stage] ?? 0, { queued: false });

  const job = await pollJob(first.job_id, onStage);

  if (job.state === 'failed') {
    const err = new Error(job.message || '转存失败，请稍后重试');
    err.code = 2002;
    throw err;
  }
  if (job.state === 'degraded') {
    return {
      mode: 'degraded',
      share_url: job.share_url || link.url,
      passcode: job.passcode || '',
      display_ttl_seconds: job.display_ttl_seconds || 600,
      message: job.message || '当前繁忙，已为你提供原始链接',
    };
  }
  return job;
}

async function mockAcquire(link, onStage) {
  if (link._state === 'bad') throw new Error('该资源已失效，换一条试试');
  if (link.disk_type === 'magnet' || link.disk_type === 'ed2k') {
    return { mode: 'direct', share_url: link.url, passcode: '', display_ttl_seconds: 600 };
  }

  // 演示也按真实阶段推进，进度条不会抢跑
  onStage?.(0, { queued: false });
  await delay(500);
  onStage?.(1, { queued: false });
  await delay(1000);
  onStage?.(2, { queued: false });
  await delay(500);

  return {
    mode: 'cached',
    share_url: `https://pan.quark.cn/s/demo${hashHex(normalizeUrl(link.url), 8)}`,
    passcode: link.password || '',
    display_ttl_seconds: 600,
    demo: true,
  };
}

/**
 * 获取资源（转存 + 分享）。
 * server 模式：POST /api/resource/:id/acquire → 命中缓存直接返回，否则轮询 /api/jobs/:id
 */
export async function acquire(link, { onStage } = {}) {
  if (!link) throw new Error('资源不存在');
  const m = await probe();
  if (m === 'server') {
    try {
      return await serverAcquire(link, onStage);
    } catch (e) {
      if (MODE === 'auto' && (e.code === 1001 || e.code === 2001)) {
        console.warn('[api] 后端获取失败，降级为演示流程');
        return mockAcquire(link);
      }
      throw e;
    }
  }
  return mockAcquire(link);
}

/* -------------------------------- 链接检测 -------------------------------- */

/**
 * 批量检测（最多 5 条/次）。只对当前可见的少量条目调用，避免打爆 CLI。
 * 返回 [{ id, state: 'ok'|'bad'|'uncertain', summary }]
 */
export async function checkLinks(items) {
  const list = (Array.isArray(items) ? items : []).filter(it => it && it.id);
  if (!list.length) return [];

  const m = await probe();
  if (m !== 'server') return [];

  try {
    const data = await postJson('/api/check/links', { items: list.slice(0, 5) });
    return Array.isArray(data?.list) ? data.list : [];
  } catch {
    return [];
  }
}

export async function getCloudTypes() {
  const m = await probe();
  if (m === 'server') {
    try {
      const res = await fetch('/api/cloud-types');
      const json = await res.json();
      const list = json?.data?.list;
      if (Array.isArray(list) && list.length) return list;
    } catch {}
  }
  return CLOUD_TYPES;
}

export async function trackClick() {
  // P5 接入
}

export function isAdNote(note) {
  return AD_RE.test(String(note || ''));
}