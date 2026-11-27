/**
 * 容量水位与桶位
 * 参数见 docs/05-transfer-cleanup.md §1：基准 10 TB、2 小时桶、保留 3 桶。
 * P3 只做「取当前 open 桶 + 准入判断」，封桶/回收留给 P4。
 */

import { config } from '../config.mjs';
import { getActiveAccount, ensureBucket, getOpenBuckets, sealBucket, bucketSummary } from '../db.mjs';

const pad = n => String(n).padStart(2, '0');

/** 2 小时桶路径：/推广中转/2026-11-26-20 */
export function bucketPathOf(d = new Date()) {
  const hour = d.getHours() - (d.getHours() % config.bucketHours);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `/推广中转/${day}-${pad(hour)}`;
}

/** 白名单校验：只允许在 推广中转 下的时间桶内写入/删除 */
export function isBucketPath(p) {
  return /^\/推广中转\/\d{4}-\d{2}-\d{2}-\d{2}$/.test(String(p || ''));
}

/**
 * 当前可写入的桶。
 * 顺手把上一时间段的 open 桶封掉（写新读旧：转存只进 open，清理只碰 sealed）。
 */
export function currentBucket(now = new Date()) {
  const p = bucketPathOf(now);
  if (!isBucketPath(p)) throw new Error(`桶路径不合规：${p}`);

  const cur = ensureBucket(p);
  for (const b of getOpenBuckets()) {
    if (b.id !== cur.id) sealBucket(b.id);
  }
  return cur;
}

/** 显式轮转，供定时任务与管理接口调用 */
export function rotateBuckets(now = new Date()) {
  const cur = currentBucket(now);
  return { current: cur.path, ...bucketSummary() };
}

/**
 * 保留桶数是否超限。
 * 删除能力（Cookie）未接入前，超限只能告警——容量不会因此下降。
 */
export function bucketOverflow() {
  const s = bucketSummary();
  const keepSealed = Math.max(0, config.bucketsKeep - 1);
  return {
    ...s,
    keep_sealed: keepSealed,
    overflow: s.sealed > keepSealed,
    // 只有显式开启回收开关，容量才会真正下降
    capacity_reclaimable: config.cleanupEnabled,
  };
}

/**
 * 容量状态：normal | warn | stop | quota_stop
 * quota_stop 表示容量未知/骤降，此时一律降级给原链接。
 */
export function capacityState(account = getActiveAccount()) {
  if (!account || !Number(account.capacity_bytes) || account.health !== 'ok') {
    return { state: 'quota_stop', ratio: null, reason: 'account_unavailable' };
  }

  const capacity = Number(account.capacity_bytes);
  const used = Number(account.used_bytes) || 0;
  const quota = Number(account.quota_bytes) || Math.round(capacity * 0.85);
  const ratio = capacity > 0 ? used / capacity : 1;

  if (used >= quota) return { state: 'stop', ratio, reason: 'quota_exceeded' };
  if (ratio >= config.capacityWarnRatio) return { state: 'warn', ratio, reason: 'near_quota' };
  return { state: 'normal', ratio, reason: null };
}

/** 单次转存的准入判断（选择性转存阈值同理，P4 才启用） */
export function admit() {
  const acct = getActiveAccount();
  const cap = capacityState(acct);
  if (cap.state === 'quota_stop') {
    return { ok: false, reason: cap.reason, capacity: cap };
  }
  if (cap.state === 'stop') {
    return { ok: false, reason: 'quota_stop', capacity: cap };
  }
  return { ok: true, reason: null, capacity: cap, account: acct };
}