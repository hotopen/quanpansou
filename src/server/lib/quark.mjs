/**
 * 夸克网盘 Provider
 * 只调用官方 Skill CLI（NDJSON 输出），不读其内部实现。
 * 详见 docs/04-quark-provider.md
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI_PATH = process.env.QUARK_CLI_PATH
  || path.join(os.homedir(), '.qwen', 'skills', 'quarkclouddrive', 'scripts', 'quark-drive.cjs');

export class QuarkError extends Error {
  constructor(code, msg, data = null) {
    super(msg);
    this.name = 'QuarkError';
    this.code = code;
    this.data = data;
    this.reason = classify(code, msg);
    this.publicMessage = PUBLIC_MESSAGES[this.reason] || '夸克网盘暂时不可用，请稍后重试';
  }
}

/** 把 CLI 错误归到「可枚举的失败原因」，供队列决定是否重试 */
function classify(code, msg) {
  const m = String(msg || '');
  if (code === -1408 || /未授权|未完成授权|认证|token/i.test(m)) return 'unbound';
  if (code === 32003 || /空间不足|容量不足|存储空间/.test(m)) return 'capacity';
  if (/验证码|验证|风控|安全校验/.test(m)) return 'captcha';
  // 41006 不存在 / 41007 share not exist / 41011 已失效 / 41012 取消分享 / 41031 分享者被封禁
  if ([41006, 41007, 41011, 41012, 41031].includes(code)
    || /share not exist|分享不存在|链接地址已失效|已失效|取消分享|封禁/.test(m)) return 'invalid_link';
  if (code === 41035 || code === 41014 || /数量限制/.test(m)) return 'quota_limit';
  if (code === -9000 || code === -9001) return 'cli_output';
  // 授权码无效 / 过期（login --token 走这条路）
  if (code === -102 || code === -101 || /授权码|code.*(invalid|expired)|invalid.*code/i.test(m)) return 'bad_auth_code';
  return 'unknown';
}

const PUBLIC_MESSAGES = {
  unbound: '网盘授权已失效，请联系管理员重新授权',
  capacity: '网盘空间不足，暂时无法转存，已为你提供原始链接',
  captcha: '网盘需要安全验证，暂时无法转存，请稍后重试',
  invalid_link: '该分享链接已失效，换一条试试',
  quota_limit: '转存数量已达上限，请稍后重试',
  cli_output: '网盘服务响应异常，请稍后重试',
  bad_auth_code: '授权码无效或已过期，请重新获取',
  unknown: '转存失败，请稍后重试',
};

/** 不可重试：重试只会浪费配额或加剧风控 */
export function isRetryable(reason) {
  return reason === 'unknown' || reason === 'cli_output';
}

function sessionId() {
  return `${Math.floor(Date.now() / 1000)}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseNdjson(stdout) {
  let result = null;
  let fallback = null;
  for (const line of String(stdout || '').split('\n')) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    let o;
    try { o = JSON.parse(s); } catch { continue; }
    if (!o || typeof o !== 'object') continue;
    if (o.type === 'result') result = o;
    else if (typeof o.code === 'number') fallback = o;
  }
  return result || fallback;
}

/**
 * 执行一条 CLI 命令，返回 result 行。
 * 非 0 code 抛 QuarkError。
 */
export function runCli(args, { timeoutMs = 60_000, sessionInput = '获取网盘分享资源' } = {}) {
  return new Promise((resolve, reject) => {
    const argv = [
      CLI_PATH, ...args,
      '--session-input', sessionInput,
      '--session-id', sessionId(),
    ];

    let child;
    try {
      child = spawn(process.execPath, argv, {
        env: { ...process.env, CLAUDECODE: '1' }, // 缺这个会 -104
        windowsHide: true,
      });
    } catch (e) {
      reject(new QuarkError(-9000, `无法启动 CLI：${e.message}`));
      return;
    }

    let out = '';
    let err = '';
    let settled = false;

    const finish = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(v);
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      finish(reject, new QuarkError(-9001, `CLI 超时（${timeoutMs}ms）`));
    }, timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', c => { out += c; });
    child.stderr?.on('data', c => { err += c; });

    child.on('error', e => finish(reject, new QuarkError(-9000, `CLI 进程错误：${e.message}`)));

    child.on('close', () => {
      const res = parseNdjson(out);
      if (!res) {
        finish(reject, new QuarkError(-9000, `CLI 输出无法解析：${(err || out).slice(0, 200)}`));
        return;
      }
      if (res.code !== 0) {
        finish(reject, new QuarkError(res.code, res.msg || '夸克操作失败', res.data));
        return;
      }
      finish(resolve, res);
    });
  });
}

/* ------------------------------- 接口 ------------------------------- */

/** 探活 + 容量。同时用于账号同步。 */
export async function health() {
  try {
    const res = await runCli(['get-user-info'], { timeoutMs: 20_000, sessionInput: '检查网盘账号状态' });
    const d = res.data || {};
    const vip = d.vipInfo || {};
    const expires = Number(vip.expiresIn);
    return {
      ok: true,
      health: 'ok',
      nickname: d.userInfo?.nickname || '',
      vip: vip.vipType || '',
      capacity: Number(vip.capacity) || 0,
      used: Number(vip.used) || 0,
      vipExpireAt: expires > 0 ? new Date(expires).toISOString() : null,
    };
  } catch (e) {
    const reason = e instanceof QuarkError ? e.reason : 'unknown';
    return {
      ok: false,
      health: reason === 'unbound' ? 'unbound' : reason === 'captcha' ? 'captcha' : 'error',
      error: e.message,
      reason,
    };
  }
}

/**
 * 转存分享链接，返回可直接用于 share 的短 FID。
 * 依赖 T1 实测：data.save_as.save_as_top_fids[]
 */
export async function saveAs({ url, passcode = '', toPath }) {
  const args = ['saveas', '--url', url];
  if (passcode) args.push('--passcode', passcode);
  if (toPath) args.push('--to-pdir-path', toPath);

  const res = await runCli(args, { timeoutMs: 180_000, sessionInput: '把这个网盘资源转存到我的网盘' });
  const data = res.data || {};
  const saveAsInfo = data.save_as || {};

  let fids = Array.isArray(saveAsInfo.save_as_top_fids) ? saveAsInfo.save_as_top_fids.filter(Boolean) : [];
  if (!fids.length && saveAsInfo.to_pdir_fid && saveAsInfo.to_pdir_fid !== '0') {
    // 兜底：个别版本只回目标目录 FID，此时交给调用方用目录差集定位
    fids = [];
  }

  return {
    fids,
    savePath: data.save_path || '',
    toPdirFid: saveAsInfo.to_pdir_fid || '',
    toPdirName: saveAsInfo.to_pdir_name || '',
    taskId: data.task_id || '',
    raw: data,
  };
}

/** 创建分享。url-type=1 公开无提取码；expired-type=1 永久（T3） */
export async function createShare({ fids, title = '', urlType = 1, expiredType = 1 }) {
  const list = (Array.isArray(fids) ? fids : [fids]).filter(Boolean);
  if (!list.length) throw new QuarkError(-401, '未提供文件 FID 列表');

  const args = ['share', ...list, '--url-type', String(urlType), '--expired-type', String(expiredType)];
  if (title) args.push('--title', title);

  const res = await runCli(args, { timeoutMs: 45_000, sessionInput: '生成一个分享链接' });
  const d = res.data || {};
  if (!d.share_url) throw new QuarkError(-403, '分享创建成功但未返回链接', d);
  return { shareUrl: d.share_url, passcode: d.passcode || '' };
}

/**
 * 列目录（直接子项，不递归）。
 * CLI 不带 --task-dir 时只回 5 条预览，故统一用 --all + --task-dir 拿全量。
 * FID 为长加密串，与 saveas 的短 FID 不可混用（T4）
 */
export async function listDir({ fid = '0' } = {}) {
  const taskDir = path.join(os.tmpdir(), 'quanpan-quark');
  fs.mkdirSync(path.join(taskDir, 'browse'), { recursive: true });

  const res = await runCli([
    'browse', '--parent-fid', String(fid),
    '--page-size', '100', '--all', '--task-dir', taskDir,
  ], { timeoutMs: 60_000, sessionInput: '查看网盘目录内容' });

  const filePath = res.data?.file_path;
  if (!filePath) return [];

  let raw = '';
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch { return []; }

  const out = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    let f;
    try { f = JSON.parse(s); } catch { continue; }
    if (!f?.fid) continue;
    out.push({
      fid: f.fid,
      name: f.filename || f.name || '',
      size: Number(f.size) || 0,
      isDir: String(f.file_type) === '0',
      createdAt: Number(f.created_at) || 0,
      updatedAt: Number(f.updated_at) || 0,
    });
  }
  return out;
}

/** 分享详情（客态，无需登录）：用于验证链接是否仍然存在 */
export async function shareDetail({ url }) {
  const res = await runCli(['share-detail', '--url', url], {
    timeoutMs: 25_000,
    sessionInput: '检查这个分享链接是否有效',
  });
  const d = res.data || {};
  return {
    title: d.token_info?.title || '',
    fileCount: Number(d.share_info?.file_num) || 0,
    files: Array.isArray(d.files) ? d.files : [],
  };
}

export const cliPath = CLI_PATH;