/**
 * 夸克网页接口（Cookie 鉴权）
 * 只用于官方 Skill 覆盖不到的能力：目录盘点与删除。
 * 安全约束：只读接口与删除接口分离，删除由 cleanup.mjs 做白名单校验后调用。
 */

import fs from 'node:fs';
import { config } from '../config.mjs';

const BASE = 'https://drive-pc.quark.cn/1/clouddrive';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let cookieHeader = '';
let cookieKeys = [];
let lastCallAt = 0;
let lastError = null;
let lastPath = '';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 读取本地 Cookie 文件。日志与返回值只暴露键名，绝不回显值。 */
export function loadCookie(filePath = config.quarkCookiePath) {
  lastPath = filePath;
  lastError = null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    cookieHeader = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean).join('; ');
  } catch (e) {
    cookieHeader = '';
    lastError = `${e.code || ''} ${e.message}`.trim();
  }
  cookieKeys = cookieHeader
    ? cookieHeader.split(';').map(s => s.split('=')[0].trim()).filter(Boolean)
    : [];
  return cookieStatus();
}

export function cookieStatus() {
  return {
    loaded: Boolean(cookieHeader),
    keys: [...cookieKeys],
    has_pus: cookieKeys.includes('__pus'),
    has_puus: cookieKeys.includes('__puus'),
    path: lastPath,
    error: lastError,
  };
}

export class QuarkWebError extends Error {
  constructor(code, msg, httpStatus) {
    super(msg);
    this.name = 'QuarkWebError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.reason = code === 31001 || httpStatus === 401 ? 'cookie_invalid' : 'web_api';
  }
}

function qs(params) {
  return new URLSearchParams({ pr: 'ucpro', fr: 'pc', uc_param_str: '', ...params });
}

async function call(method, apiPath, { params = {}, body = null, minGapMs = 300 } = {}) {
  if (!cookieHeader && !lastPath) loadCookie(); // 惰性加载，避免调用方漏调
  if (!cookieHeader) throw new QuarkWebError(31001, `未配置 Cookie（${lastError || lastPath || '未加载'}）`);

  const wait = minGapMs - (Date.now() - lastCallAt);
  if (lastCallAt && wait > 0) await sleep(wait);

  const url = `${BASE}${apiPath}?${qs(params)}`;
  const headers = {
    Cookie: cookieHeader,
    Referer: 'https://pan.quark.cn/',
    'User-Agent': UA,
    Accept: 'application/json, text/plain, */*',
  };
  if (body) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    throw new QuarkWebError(5000, `网络错误：${e.message}`);
  } finally {
    lastCallAt = Date.now();
  }

  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}

  if (!json) throw new QuarkWebError(5000, `响应无法解析（HTTP ${res.status}）`, res.status);
  if (json.code !== 0) {
    const msg = String(json.message || `HTTP ${res.status}`).replace(/&#39;/g, "'");
    // 50052 / 31001：Cookie 失效。给出可操作的提示，而不是原始报错
    if (json.code === 50052 || json.code === 31001 || /token.*invalid/i.test(msg)) {
      throw new QuarkWebError(50052, 'Cookie 已失效，请在后台「夸克账号接入 → Cookie」重新扫码登录', res.status);
    }
    throw new QuarkWebError(json.code ?? 5000, msg, res.status);
  }
  return json.data;
}

/** 列目录（自动分页）。返回扁平数组，字段已归一。 */
export async function webListDir(fid = '0', { pageSize = 100, maxPages = 20 } = {}) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const data = await call('GET', '/file/sort', {
      params: {
        pdir_fid: String(fid),
        _page: String(page),
        _size: String(pageSize),
        _fetch_total: '1',
        _fetch_sub_dirs: '0',
        _sort: 'file_type:asc,updated_at:desc',
      },
    });

    const list = Array.isArray(data?.list) ? data.list : [];
    for (const f of list) {
      out.push({
        fid: f.fid,
        name: f.file_name || f.filename || '',
        size: Number(f.size) || 0,
        isDir: Number(f.file_type) === 0,
        createdAt: Number(f.created_at) || 0,
        updatedAt: Number(f.updated_at) || 0,
      });
    }

    if (list.length < pageSize) break;
    if (page === maxPages) break;
  }
  return out;
}

/** 按路径逐级找目录 fid，例如 /推广中转/2026-11-26-20 */
export async function resolvePath(p) {
  const parts = String(p || '').split('/').filter(Boolean);
  let fid = '0';
  for (const name of parts) {
    const items = await webListDir(fid);
    const hit = items.find(it => it.isDir && it.name === name);
    if (!hit) return null;
    fid = hit.fid;
  }
  return fid;
}

/**
 * 删除文件/目录。
 * actionType=2 是网页「删除」的行为（进回收站），是否释放容量需实测。
 * 调用方必须先做路径白名单与 FID 来源校验。
 */
export async function webDelete(fids, { pdirFid = '0', actionType = 2 } = {}) {
  const list = (Array.isArray(fids) ? fids : [fids]).filter(Boolean);
  if (!list.length) throw new QuarkWebError(4001, '没有要删除的 fid');
  if (list.length > 50) throw new QuarkWebError(4001, '单批删除不能超过 50 个');

  const data = await call('POST', '/file/delete', {
    body: { action_type: actionType, filelist: list, pdir_fid: String(pdirFid), exclude_fids: [] },
    minGapMs: 0,
  });
  return data;
}

/**
 * 递归统计目录下的文件数与总体积。
 * 只读，用于 dry-run 与回收前核对。
 */
export async function measureTree(fid, { maxDepth = 6, depth = 0, budget = { files: 0, bytes: 0, dirs: 0 } } = {}) {
  if (depth > maxDepth) return budget;

  const items = await webListDir(fid);
  budget.dirs += items.filter(it => it.isDir).length;

  for (const it of items) {
    if (it.isDir) {
      await measureTree(it.fid, { maxDepth, depth: depth + 1, budget });
    } else {
      budget.files += 1;
      budget.bytes += it.size;
    }
  }
  return budget;
}

export const webApiBase = BASE;