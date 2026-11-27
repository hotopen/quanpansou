/**
 * 转存队列：单并发串行 worker
 * 状态机见 docs/05-transfer-cleanup.md §2.1
 *
 * acquire 的三种返回：cached（命中分享缓存）/ job（排队或执行中）/ degraded（降级原链接）
 */

import { config } from '../config.mjs';
import {
  getDb,
  getResource, bumpHitCount, logEvent,
  getActiveTransfer, createTransfer, getTransfer, updateTransfer, bumpTransferAttempts,
  getPendingTransfer, findValidShare, createShare, getActiveAccount, countTransfers,
  upsertActiveAccount, touchAccountHealth, setBucketFid, setResourceCheck,
  getSetting, setSetting,
} from '../db.mjs';
import { admit, currentBucket, capacityState } from './capacity.mjs';
import * as quark from './quark.mjs';

const QUARK_SHARE_RE = /^https?:\/\/pan\.quark\.cn\/s\/[A-Za-z0-9_-]+/;

let workerRunning = false;
let lastFinishAt = 0;
/** 熔断：验证码/容量满时暂停一段时间，避免连续撞墙 */
let pausedUntil = 0;
let pauseReason = null;
/** 水位状态变化时才写事件，避免每轮探活都落一条 */
let lastQuotaState = null;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function apiError(code, message) {
  const e = new Error(message);
  e.code = code;
  e.publicMessage = message;
  return e;
}

/* ------------------------------- 对外 ------------------------------- */

const PAUSE_UNTIL_KEY = 'queue_paused_until';
const PAUSE_REASON_KEY = 'queue_pause_reason';

/** 暂停状态：内存（熔断）与 settings（人工/重启）取较晚的一个 */
export function pauseInfo() {
  let until = pausedUntil;
  const iso = getSetting(PAUSE_UNTIL_KEY, '');
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isFinite(t)) until = Math.max(until, t);

  const remain = until - Date.now();
  if (remain <= 0) return { paused: false, reason: null, remain_ms: 0 };
  return {
    paused: true,
    reason: pauseReason || getSetting(PAUSE_REASON_KEY, 'manual') || 'manual',
    remain_ms: remain,
  };
}

/**
 * 账号恢复正常（重新授权 / 探活通过）时解除熔断类暂停。
 * 只清 unbound / captcha / capacity 这类自动熔断；人工暂停（manual）保持不动。
 */
export function clearBreaker() {
  const p = pauseInfo();
  if (!p.paused) return false;
  if (p.reason === 'manual' || !p.reason) return false;

  pausedUntil = 0;
  pauseReason = null;
  setSetting(PAUSE_UNTIL_KEY, '');
  setSetting(PAUSE_REASON_KEY, '');
  logEvent('queue_resumed', null, { source: 'breaker_cleared', reason: p.reason });
  console.log(`[queue] 账号已恢复，解除 ${p.reason} 熔断`);
  if (getPendingTransfer()) kick();
  return true;
}

/** 管理接口用：人工暂停/恢复。恢复会立刻把积压任务推起来。 */
export function setQueuePaused({ paused, minutes = 60, reason = 'manual' } = {}) {
  if (paused) {
    const mins = Math.max(1, Math.min(Number(minutes) || 60, 7 * 24 * 60));
    const until = Date.now() + mins * 60_000;
    pausedUntil = until;
    pauseReason = reason;
    setSetting(PAUSE_UNTIL_KEY, new Date(until).toISOString());
    setSetting(PAUSE_REASON_KEY, reason);
    logEvent('queue_paused', null, { reason, minutes: mins, source: 'admin' });
    console.warn(`[queue] 人工暂停 ${mins} 分钟：${reason}`);
  } else {
    pausedUntil = 0;
    pauseReason = null;
    setSetting(PAUSE_UNTIL_KEY, '');
    setSetting(PAUSE_REASON_KEY, '');
    logEvent('queue_resumed', null, { source: 'admin' });
    console.log('[queue] 已恢复');
    if (getPendingTransfer()) kick();
  }
  return pauseInfo();
}

export function queueStats() {
  const c = countTransfers();
  const p = pauseInfo();
  return {
    ...c,
    running: workerRunning ? Math.max(c.running, 1) : c.running,
    paused: p.paused ? p.reason : null,
    paused_for_ms: p.remain_ms,
  };
}

export function isPaused() {
  return pauseInfo().paused;
}

/** 账号探活 + 容量同步（启动时、每 30 分钟） */
export async function syncAccount() {
  const h = await quark.health();
  if (h.ok) {
    upsertActiveAccount({
      nickname: h.nickname,
      vipType: h.vip,
      capacity: h.capacity,
      used: h.used,
      vipExpireAt: h.vipExpireAt,
      health: 'ok',
      lastError: null,
    });
    // 解除授权后重新授权成功：账号好了但熔断还挂着，不清掉用户会以为授权没生效
    clearBreaker();
  } else {
    touchAccountHealth(h.health, h.error || null);
    if (h.health === 'unbound' || h.health === 'captcha') {
      pausedUntil = Date.now() + 30 * 60_000;
      pauseReason = h.health;
      logEvent('account_unhealthy', null, { health: h.health, error: h.error });
    }
  }

  const cap = capacityState(getActiveAccount());
  if (cap.state !== lastQuotaState) {
    if (cap.state !== 'normal') {
      const pct = cap.ratio === null ? '未知' : `${(cap.ratio * 100).toFixed(1)}%`;
      logEvent('quota_warn', null, { state: cap.state, ratio: cap.ratio, reason: cap.reason });
      console.warn(`[quota] 进入 ${cap.state}，水位 ${pct}`);
    }
    lastQuotaState = cap.state;
  }

  return h;
}

/**
 * 获取资源：命中缓存直接返回，否则入队。
 * @returns {{mode:'cached'|'job'|'degraded'|'direct', ...}}
 */
export function acquire({ resourceId }) {
  const id = Number(resourceId);
  const res = id > 0 ? getResource(id) : null;
  if (!res) throw apiError(2001, '资源不存在');

  bumpHitCount(id);

  // 非夸克：本来就没有转存能力，直接给原链接
  if (res.disk_type !== 'quark') {
    return {
      mode: 'direct',
      share_url: res.source_url || res.url_norm,
      passcode: res.passcode || '',
      display_ttl_seconds: config.displayTtlSeconds,
    };
  }

  // 1) 分享缓存命中
  const cached = findValidShare(id);
  if (cached) {
    return {
      mode: 'cached',
      job_id: cached.transfer_id,
      share_url: cached.share_url,
      passcode: cached.passcode || '',
      display_ttl_seconds: config.displayTtlSeconds,
      expires_at: null,
      promo: null,
    };
  }

  // 已知失效：直接给原链接，不占用队列
  if (res.status === 'invalid' || res.status === 'blocked') {
    return degrade(res, 'invalid_link', '该资源已失效，换一条试试');
  }

  // 2) 已有活动任务
  const active = getActiveTransfer(id);
  if (active && (active.state === 'pending' || active.state === 'running')) {
    kick();
    return {
      mode: 'job',
      job_id: active.id,
      state: active.state,
      stage: active.stage || null,
      poll_after_ms: 800,
      queue_ahead: countTransfers().pending,
    };
  }
  if (active && active.state === 'succeeded' && !cached) {
    // 转存成功但分享缺失（进程中断等），降级以免前端空等
    logEvent('share_missing', active.id, { resource_id: id });
    return degrade(res, 'share_missing');
  }

  // 3) 准入判断
  if (isPaused()) return degrade(res, pauseReason || 'paused');
  const ad = admit();
  if (!ad.ok) {
    logEvent('acquire_degraded', id, { reason: ad.reason });
    return degrade(res, ad.reason);
  }

  // 4) 入队
  let bucket;
  try {
    bucket = currentBucket();
  } catch (e) {
    logEvent('bucket_error', id, { error: e.message });
    return degrade(res, 'bucket_error');
  }

  const jobId = createTransfer({
    resourceId: id,
    accountId: ad.account?.id ?? null,
    bucketId: bucket.id,
  });
  logEvent('acquire_enqueued', jobId, { resource_id: id, bucket: bucket.path });
  kick();

  return {
    mode: 'job',
    job_id: jobId,
    state: 'pending',
    stage: null,
    poll_after_ms: 600,
    queue_ahead: countTransfers().pending,
  };
}

function degrade(res, reason, message) {
  return {
    mode: 'degraded',
    reason,
    share_url: res.source_url || res.url_norm,
    passcode: res.passcode || '',
    display_ttl_seconds: config.displayTtlSeconds,
    message: message || '当前繁忙，已为你提供原始链接',
  };
}

export function jobView(jobId) {
  const t = getTransfer(Number(jobId));
  if (!t) throw apiError(2001, '任务不存在');

  const base = {
    job_id: t.id,
    state: t.state,
    stage: t.stage || null,
    elapsed_ms: Math.max(0, Date.now() - Date.parse(t.created_at)),
    display_ttl_seconds: config.displayTtlSeconds,
  };

  if (t.state === 'succeeded') {
    const share = findValidShare(t.resource_id);
    if (!share) {
      return { ...base, state: 'degraded', reason: 'share_missing', message: '分享已失效，请重新获取' };
    }
    return {
      ...base,
      share_url: share.share_url,
      passcode: share.passcode || '',
      expires_at: t.expires_at || null,
      promo: null,
    };
  }

  if (t.state === 'failed') {
    return {
      ...base,
      reason: t.error_code || 'transfer_failed',
      message: t.error_msg || '转存失败，请稍后重试',
    };
  }

  return { ...base, poll_after_ms: 800, queue_ahead: countTransfers().pending };
}

/* ------------------------------- worker ------------------------------- */

function kick() {
  if (workerRunning) return;
  workerRunning = true;
  setImmediate(async () => {
    try {
      for (;;) {
        if (isPaused()) break;
        const t = getPendingTransfer();
        if (!t) break;

        // 间隔带随机抖动，避免固定节奏触发频控（联调设 0 则不限速）
        const base = config.quarkMinGapMs;
        const gap = base > 0 ? base + Math.random() * 5000 : 0;
        const wait = gap - (Date.now() - lastFinishAt);
        if (lastFinishAt && wait > 0) await sleep(wait);

        await runOne(t);
        lastFinishAt = Date.now();
      }
    } catch (e) {
      console.error('[queue] worker 异常：', e);
    } finally {
      workerRunning = false;
      // 期间可能又入队
      if (!isPaused() && getPendingTransfer()) kick();
    }
  });
}

function pause(reason, minutes) {
  pausedUntil = Date.now() + minutes * 60_000;
  pauseReason = reason;
  setSetting(PAUSE_UNTIL_KEY, new Date(pausedUntil).toISOString());
  setSetting(PAUSE_REASON_KEY, reason);
  logEvent('queue_paused', null, { reason, minutes, source: 'breaker' });
  console.warn(`[queue] 熔断 ${minutes} 分钟：${reason}`);
}

async function runOne(t) {
  return runAttempts(t);
}

async function runAttempts(t) {
  const max = Math.max(1, config.transferMaxAttempts);

  for (let attempt = 1; attempt <= max; attempt++) {
    updateTransfer(t.id, { state: 'running', stage: 'verifying', error_code: null, error_msg: null });
    bumpTransferAttempts(t.id);

    try {
      await doTransfer(t);
      return;
    } catch (e) {
      const reason = e.reason || 'unknown';
      const retryable = quark.isRetryable(reason) && attempt < max;

      logEvent('transfer_attempt_failed', t.id, {
        attempt, reason, code: e.code ?? null, msg: String(e.message || '').slice(0, 300),
      });

      if (!retryable) {
        updateTransfer(t.id, {
          state: 'failed',
          stage: null,
          error_code: String(e.code ?? 5000),
          error_msg: e.publicMessage || '转存失败，请稍后重试',
          finished_at: new Date().toISOString(),
        });
        if (reason === 'captcha') pause('captcha', 60);
        if (reason === 'capacity') pause('capacity', 30);
        if (reason === 'unbound') {
          touchAccountHealth('unbound', e.message);
          pause('unbound', 60);
        }
        return;
      }

      const backoff = [2000, 6000, 18000][attempt - 1] ?? 18000;
      console.warn(`[queue] 任务 ${t.id} 第 ${attempt} 次失败（${reason}），${backoff}ms 后重试`);
      await sleep(backoff);
    }
  }
}

async function doTransfer(t) {
  const resource = getResource(t.resource_id);
  if (!resource) throw apiError(2001, '资源不存在');

  const url = resource.source_url || resource.url_norm;
  if (!QUARK_SHARE_RE.test(url)) {
    const e = new quark.QuarkError(-9002, '不是有效的夸克分享链接', { url });
    throw e;
  }

  // 1) 验证链接（客态检测，不占转存额度）
  updateTransfer(t.id, { stage: 'verifying' });
  const verdict = await verifyResource(resource);
  if (verdict === 'invalid') {
    throw new quark.QuarkError(41006, '该分享链接已失效', { stage: 'verify' });
  }

  const bucket = t.bucket_id ? getBucketById(t.bucket_id) : currentBucket();
  if (!bucket) throw apiError(5000, '桶位不存在');

  // 2) 转存
  updateTransfer(t.id, { stage: 'transferring', bucket_id: bucket.id });
  const saved = await quark.saveAs({
    url,
    passcode: resource.passcode || '',
    toPath: bucket.path,
  });

  const fids = saved.fids || [];
  if (!fids.length) {
    throw new quark.QuarkError(-9003, '转存成功但未返回文件 FID', { savePath: saved.savePath });
  }
  if (saved.toPdirFid) setBucketFid(bucket.id, saved.toPdirFid);

  // 3) 分享
  updateTransfer(t.id, {
    stage: 'sharing',
    file_fid: fids[0],
    pdir_fid: saved.toPdirFid || null,
    file_name: resource.title || '',
  });

  const title = (resource.title || '网盘资源').slice(0, 40);
  const share = await quark.createShare({ fids, title });

  updateTransfer(t.id, {
    state: 'succeeded',
    stage: 'done',
    file_fid: fids[0],
    finished_at: new Date().toISOString(),
    expires_at: null,
  });

  createShare({
    transferId: t.id,
    accountId: t.account_id || getActiveAccount()?.id || null,
    shareUrl: share.shareUrl,
    passcode: share.passcode,
  });

  logEvent('transfer_ok', t.id, {
    resource_id: t.resource_id,
    share_url: share.shareUrl,
    bucket: bucket.path,
  });
}

/* 内部：按 id 取桶行 */
function getBucketById(id) {
  return getDb().prepare('SELECT * FROM buckets WHERE id = ?').get(id) || null;
}

/**
 * 转存前的链接验证。
 * 6 小时内检测过就复用结论；网络类失败不阻断，交给 saveas 自己报错。
 */
async function verifyResource(resource) {
  if (resource.status === 'invalid' || resource.status === 'blocked') return 'invalid';

  const at = resource.check_at ? Date.parse(resource.check_at) : NaN;
  if (Number.isFinite(at) && Date.now() - at < config.checkTtlHours * 3600_000) return 'ok';

  const url = resource.source_url || resource.url_norm;
  try {
    await quark.shareDetail({ url });
    setResourceCheck(resource.id, 'active');
    return 'ok';
  } catch (e) {
    if (e instanceof quark.QuarkError && e.reason === 'invalid_link') {
      setResourceCheck(resource.id, 'invalid');
      return 'invalid';
    }
    return 'unknown';
  }
}