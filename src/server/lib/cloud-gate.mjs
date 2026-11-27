/**
 * 网盘类型开关
 *
 * 站点当前只想展示夸克，其他类型的资源照样落库（以后开放时立即可用），
 * 但不下发给前端 —— 结果页只渲染拿到的那几类，Tab 自然只剩夸克。
 */

import { getSetting, setSetting, deleteSetting } from '../db.mjs';
import { CLOUD_TYPES } from '../../../public/js/icons.js';

const S_TYPES = 'enabled_cloud_types';
/** 默认只开放夸克；其余等运营手动打开 */
const DEFAULT_TYPES = ['quark'];

const ALL_IDS = CLOUD_TYPES.map(t => t.id);

function badRequest(msg) {
  const e = new Error(msg);
  e.code = 4001;
  e.publicMessage = msg;
  return e;
}

/** 后台用：全部类型 + 中文名，方便渲染开关 */
export function cloudTypeOptions() {
  return CLOUD_TYPES.map(t => ({ id: t.id, name: t.name, short: t.short, color: t.color }));
}

/** 当前开放的网盘类型 */
export function enabledCloudTypes() {
  const raw = getSetting(S_TYPES, null);
  if (raw === null) return [...DEFAULT_TYPES];

  const list = String(raw).split(',').map(s => s.trim()).filter(Boolean);
  const valid = list.filter(id => ALL_IDS.includes(id));
  // 设置里全是垃圾值（比如手改错了）→ 回退默认，避免站点直接无结果
  return valid.length ? [...new Set(valid)] : [...DEFAULT_TYPES];
}

/** 全量替换开放列表。先验完整再落库。 */
export function saveEnabledCloudTypes(list) {
  if (!Array.isArray(list)) throw badRequest('网盘类型必须是数组');
  const ids = [...new Set(list.map(v => String(v).trim()).filter(Boolean))];
  if (!ids.length) throw badRequest('至少要开放一个网盘类型，否则搜索永远是空的');

  const bad = ids.filter(id => !ALL_IDS.includes(id));
  if (bad.length) throw badRequest(`不认识的网盘类型：${bad.slice(0, 3).join(', ')}`);

  setSetting(S_TYPES, ids.join(','));
  return ids;
}

/** 恢复默认（只开放夸克） */
export function resetEnabledCloudTypes() {
  deleteSetting(S_TYPES);
  return [...DEFAULT_TYPES];
}

/**
 * 按开放列表裁剪 merged_by_type。
 * 返回裁剪后的结构、可见条数、以及被隐藏的条数（前端空态要靠它解释「为什么没有结果」）。
 */
export function filterMerged(merged, allowSet) {
  const out = {};
  let total = 0;
  let hidden = 0;

  for (const [type, list] of Object.entries(merged || {})) {
    if (!Array.isArray(list) || !list.length) continue;
    if (!allowSet.has(type)) {
      hidden += list.length;
      continue;
    }
    out[type] = list;
    total += list.length;
  }

  return { merged: out, total, hidden };
}

/** 便捷入口：用当前设置裁剪 */
export function gateMerged(merged) {
  return filterMerged(merged, new Set(enabledCloudTypes()));
}