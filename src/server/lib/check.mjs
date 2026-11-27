/**
 * 链接检测：客态 share-detail，不登录、不消耗转存额度。
 * 结论写回 resources.status / check_at，前端据此显示「有效 / 失效 / 未检测」。
 */

import { config } from '../config.mjs';
import { setResourceCheck, findResourceId, getResource } from '../db.mjs';
import { shareDetail, QuarkError } from './quark.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 只有夸克能做真实检测；其他网盘一律「未确定」 */
export function canCheck(diskType) {
  return diskType === 'quark';
}

/**
 * 检测单条并返回 { id, state, summary }。
 * state: ok | bad | uncertain（网络类失败不判失效）
 */
export async function checkOne({ id, diskType, url }) {
  const rid = Number(id) > 0 ? Number(id) : null;
  const res = rid ? getResource(rid) : null;

  const type = diskType || res?.disk_type || '';
  const link = url || res?.source_url || res?.url_norm || '';

  if (!canCheck(type)) {
    return { id: rid, url: link, disk_type: type, state: 'uncertain', summary: '该网盘暂不支持检测' };
  }
  if (!link) {
    return { id: rid, url: '', disk_type: type, state: 'uncertain', summary: '缺少链接' };
  }

  try {
    const d = await shareDetail({ url: link });
    if (rid) setResourceCheck(rid, 'active');
    return {
      id: rid,
      url: link,
      disk_type: type,
      state: 'ok',
      summary: d.title ? `《${d.title}》${d.fileCount} 项` : '',
    };
  } catch (e) {
    const reason = e instanceof QuarkError ? e.reason : 'unknown';
    if (reason === 'invalid_link') {
      const target = rid || findResourceId(type, link);
      if (target) setResourceCheck(target, 'invalid');
      return {
        id: rid,
        url: link,
        disk_type: type,
        state: 'bad',
        summary: e.publicMessage || '链接已失效',
      };
    }
    // 未授权 / 验证码 / 网络异常：不把资源判死
    return { id: rid, url: link, disk_type: type, state: 'uncertain', summary: '暂时无法检测' };
  }
}

/** 批量检测，最多 checkBatchMax 条，限并发 checkConcurrency */
export async function checkMany(items) {
  const list = (Array.isArray(items) ? items : [])
    .slice(0, config.checkBatchMax)
    .filter(it => it && (it.id || it.url));

  const out = new Array(list.length);
  let cursor = 0;

  const worker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= list.length) return;
      const it = list[i];
      out[i] = await checkOne({
        id: it.id ?? it.resource_id,
        diskType: it.disk_type,
        url: it.url,
      });
      if (i < list.length - 1) await sleep(200);
    }
  };

  const n = Math.min(config.checkConcurrency, list.length);
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}