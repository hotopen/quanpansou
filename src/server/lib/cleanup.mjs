/**
 * 容量回收：只删 /推广中转/ 下的 sealed 桶
 *
 * 硬约束（来自 docs/05-transfer-cleanup.md §4.4）：
 * - 路径必须匹配 /^\/推广中转\/\d{4}-\d{2}-\d{2}-\d{2}$/
 * - 只删数据库里 state=sealed 的桶，open 桶永不删除
 * - FID 只来自本次 browse 的实际结果，不接受外部传入
 * - 任一批失败 → 立即停止，不改数据库状态
 */

import { config } from '../config.mjs';
import { logEvent, getDb, settleBucketDeletion } from '../db.mjs';
import { isBucketPath } from './capacity.mjs';
import {
  loadCookie, resolvePath, webListDir, measureTree, webDelete, QuarkWebError,
} from './quark-web.mjs';

const BATCH_MAX = 50;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function assertBucketPath(p) {
  if (!isBucketPath(p)) throw new Error(`拒绝操作：${p} 不在桶白名单`);
}

function bucketRow(id) {
  return getDb().prepare('SELECT * FROM buckets WHERE id = ?').get(id) || null;
}

/** dry-run：只盘点，不发删除请求 */
export async function planBucket({ bucketId, path }) {
  const target = path || bucketRow(bucketId)?.path;
  assertBucketPath(target);

  loadCookie();

  const fid = await resolvePath(target);
  if (!fid) {
    return { path: target, exists: false, itemCount: 0, files: 0, bytes: 0, dirs: 0 };
  }

  const items = await webListDir(fid);
  const size = await measureTree(fid);

  return {
    path: target,
    exists: true,
    fid,
    itemCount: items.length,
    names: items.slice(0, 20).map(x => x.name),
    files: size.files,
    bytes: size.bytes,
    dirs: size.dirs,
  };
}

/**
 * 回收一个 sealed 桶。
 * dryRun=true 只盘点；否则分批删除并复核。
 */
export async function cleanBucket({ bucketId, path, dryRun = true }) {
  const row = bucketId ? bucketRow(bucketId) : null;
  const target = path || row?.path;
  assertBucketPath(target);

  if (row && row.state !== 'sealed') {
    throw new Error(`拒绝清理：桶 ${target} 当前状态为 ${row.state}，只有 sealed 可回收`);
  }

  const plan = await planBucket({ bucketId, path: target });
  if (!plan.exists || plan.itemCount === 0) {
    if (row && !dryRun) settleBucketDeletion(row.id);
    return { ...plan, dryRun, deleted: 0, note: '目录为空或不存在' };
  }

  if (dryRun) {
    return { ...plan, dryRun: true, wouldDelete: plan.itemCount };
  }

  if (!config.cleanupEnabled) {
    return { ...plan, dryRun: true, skipped: true, note: 'CLEANUP_ENABLED 未开启，只盘点不删除' };
  }

  // 逐批删除
  const items = await webListDir(plan.fid);
  let deleted = 0;

  for (let i = 0; i < items.length; i += BATCH_MAX) {
    const batch = items.slice(i, i + BATCH_MAX);
    try {
      await webDelete(batch.map(x => x.fid), { pdirFid: plan.fid, actionType: 2 });
    } catch (e) {
      logEvent('cleanup_failed', row?.id ?? null, {
        path: target, deleted, batch: batch.length,
        code: e instanceof QuarkWebError ? e.code : null,
        msg: String(e.message || '').slice(0, 200),
      });
      throw e; // 失败即停，不动数据库状态
    }
    deleted += batch.length;
    if (i + BATCH_MAX < items.length) await sleep(1500 + Math.random() * 2500);
  }

  // 复核：目录应为空
  const left = await webListDir(plan.fid);
  if (left.length) {
    logEvent('cleanup_incomplete', row?.id ?? null, { path: target, left: left.length, deleted });
    throw new Error(`删除后仍有 ${left.length} 项残留，已停止`);
  }

  if (row) settleBucketDeletion(row.id);
  logEvent('cleanup_ok', row?.id ?? null, { path: target, deleted, files: plan.files, bytes: plan.bytes });

  return { ...plan, dryRun: false, deleted, left: 0 };
}