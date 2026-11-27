/** 搜索编排：缓存 → PanSou → 清洗 → 落库 → 回写缓存 */

import { config } from '../config.mjs';
import { cacheGet, cachePut, upsertResources, getResourceStates } from '../db.mjs';
import { pansouSearch } from './pansou.mjs';
import { gateMerged } from './cloud-gate.mjs';
import { normalizeUrl, dedupKey, parseMeta, scoreLink, extractPasscode } from '../../../public/js/util.js';

/** 检测结论的有效期：6 小时内不重复探测 */
const CHECK_TTL_MS = config.checkTtlHours * 3600_000;

const AD_RE = new RegExp([
  '\\d+T免费资源', '\\d+T资源', '免费资源大?合集', '资源大合集', '流量变现',
  '加\\s*(VX|vx|微信|QQ|扣扣|群)\\s*[:：]?\\s*[0-9A-Za-z]',
  '进群.{0,6}资源', '资源.{0,4}进群', '网盘搜索.{0,4}(小程序|神器)',
  '关注.{0,4}公众号', '扫码.{0,6}(资源|获取|观看)', '资源违规', '涉嫌违规',
  '两分钟.{0,4}删除', '请勿相信.{0,6}第三方', '第三方.{0,6}广告',
  '保存到(自己|您).{0,4}网盘', '资源全部来自第三方',
].join('|'));

function cleanTitle(note) {
  return String(note || '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function isAd(note) {
  return AD_RE.test(String(note || ''));
}

/**
 * 清洗上游结果：广告过滤、去重、元数据解析、评分排序
 */
export function cleanMerged(mergedByType, kw) {
  const out = {};
  const seen = new Map();
  let total = 0;
  let ad = 0;
  let dup = 0;

  for (const [type, list] of Object.entries(mergedByType || {})) {
    if (!Array.isArray(list)) continue;
    const arr = [];

    for (const raw of list) {
      if (!raw || !raw.url) continue;

      const note = String(raw.note || raw.title || '').replace(/\s+/g, ' ').trim();

      if (isAd(note)) { ad += 1; continue; }

      const url = normalizeUrl(raw.url);
      if (!url) continue;

      // 按「分享 ID」去重：同一链接带/不带 pwd 视为同一资源
      const key = `${type}|${dedupKey(url)}`;
      const hit = seen.get(key);
      if (hit) {
        dup += 1;
        // 已存在的那条没有提取码、新的带提取码 → 补全，方便用户直接打开
        const pwd = raw.password || extractPasscode(raw.url) || '';
        if (!hit.item.password && pwd) {
          hit.item.password = pwd;
          hit.item.url = url;
          hit.item.source_url = String(raw.url);
        }
        continue;
      }

      const meta = parseMeta(note);
      const password = raw.password || extractPasscode(raw.url) || '';

      const item = {
        disk_type: type,
        url,
        source_url: String(raw.url),
        password,
        note: note || '网盘资源',
        datetime: raw.datetime || '',
        source: raw.source || '',
        size_bytes: Number.isFinite(raw.size_bytes) && raw.size_bytes > 0 ? raw.size_bytes : null,
        meta,
        _state: 'pending', // 真实状态在落库后按检测记录回填
      };
      item._score = scoreLink(item, kw, meta);

      arr.push(item);
      seen.set(key, { item });
      total += 1;
    }

    arr.sort((a, b) => (b._score || 0) - (a._score || 0));
    if (arr.length) out[type] = arr;
  }

  return { merged: out, total, dropped: { ad, duplicate: dup } };
}

function persist(merged) {
  const rows = [];
  for (const [type, list] of Object.entries(merged)) {
    for (const it of list) {
      rows.push({
        disk_type: type,
        source_url: it.source_url,
        url_norm: it.url,
        passcode: it.password,
        title: cleanTitle(it.note),
        note_raw: it.note,
        size_bytes: it.size_bytes,
        meta: it.meta,
        source: it.source,
        published_at: it.datetime || null,
      });
    }
  }
  if (!rows.length) return;

  const ids = upsertResources(rows);
  for (const [type, list] of Object.entries(merged)) {
    for (const it of list) {
      const id = ids.get(`${type}|${it.url}`);
      if (id) it.id = id;
    }
  }

  applyKnownStates(merged);
}

/**
 * 用已入库的检测记录替换 _state：
 * invalid/blocked → bad；6 小时内检测过且有效 → ok；其余 → pending（交由前端按需检测）
 * 最后按「有效 → 不确定 → 待检测 → 失效」稳定分层，失效的沉底。
 */
const STATE_RANK = { ok: 0, uncertain: 1, checking: 1, pending: 2, bad: 3 };

function applyKnownStates(merged) {
  const ids = [];
  for (const list of Object.values(merged || {})) {
    for (const it of list) if (it.id) ids.push(it.id);
  }
  if (!ids.length) return;

  const states = getResourceStates(ids);
  for (const list of Object.values(merged)) {
    for (const it of list) {
      const row = states.get(it.id);
      if (!row) continue;
      if (row.status === 'invalid' || row.status === 'blocked') {
        it._state = 'bad';
        continue;
      }
      const at = row.check_at ? Date.parse(row.check_at) : NaN;
      it._state = Number.isFinite(at) && Date.now() - at < CHECK_TTL_MS ? 'ok' : 'pending';
    }
    list.sort((a, b) => (STATE_RANK[a._state] ?? 2) - (STATE_RANK[b._state] ?? 2));
  }
}

export async function search({ kw, cloudTypes, refresh = false } = {}) {
  const k = String(kw || '').trim();
  if (!k) {
    const e = new Error('请输入搜索关键词');
    e.code = 1002;
    e.publicMessage = '请输入搜索关键词';
    throw e;
  }
  if (k.length > config.cacheMaxKwLen) {
    const e = new Error('关键词过长');
    e.code = 1002;
    e.publicMessage = '关键词过长，请精简后再试';
    throw e;
  }

  const norm = k.toLowerCase();
  const started = Date.now();

  if (!refresh) {
    const cached = cacheGet(norm);
    if (cached) {
      // 缓存里存的是当时的 _state，命中时用最新检测记录覆盖，避免把已失效的仍显示为有效
      applyKnownStates(cached.payload.merged_by_type);
      // 缓存存的是全量：网盘开放列表改了，缓存不用重建，只在下发时裁剪
      const g = gateMerged(cached.payload.merged_by_type);
      return {
        ...cached.payload,
        merged_by_type: g.merged,
        total: g.total,
        hidden_total: g.hidden,
        all_total: cached.payload.total,
        cached: true,
        elapsed_ms: Date.now() - started,
        fetched_at: cached.fetched_at,
      };
    }
  }

  const upstream = await pansouSearch({ kw: k, cloudTypes, refresh });
  const { merged, total, dropped } = cleanMerged(upstream.merged_by_type, k);

  persist(merged);

  // 缓存写全量：以后开放别的网盘时，历史缓存里也已经有那些数据
  const payload = { total, merged_by_type: merged, dropped };

  // 空结果缓存时间短，避免热门词刚上架时长时间空窗
  const ttl = total > 0 ? config.cacheTtlMin : Math.min(5, config.cacheTtlMin);
  cachePut(norm, payload, total, ttl);

  const g = gateMerged(merged);

  return {
    merged_by_type: g.merged,
    total: g.total,
    hidden_total: g.hidden,
    all_total: total,
    dropped,
    cached: false,
    elapsed_ms: Date.now() - started,
    upstream_total: upstream.total,
  };
}