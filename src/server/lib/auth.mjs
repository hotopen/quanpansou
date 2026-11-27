/**
 * 管理后台账号密码（P6.1）
 *
 * 凭据来源优先级：
 *   1. secrets/admin.credentials（存在即用；后台改密也写这里）
 *   2. 环境变量 ADMIN_USER + ADMIN_PASS（首次启动落盘到上面这个文件）
 *   3. 自动生成随机密码并写入上面这个文件
 *
 * 为什么文件优先：后台改过密码之后，若环境变量仍写着初始值，
 * 重启就会被覆盖回默认密码。文件是唯一事实来源，env 只用于首次播种。
 *
 * 强制改密：初始密码（admin123 或随机生成）带 must_change 标记，
 * 在改掉之前除「改密 / 登出 / 查询会话」外的管理接口一律拒绝。
 *
 * 会话保存在内存（重启失效），HttpOnly Cookie 承载，24 小时过期。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../config.mjs';

const SESSION_TTL_MS = 24 * 3600_000;
const sessions = new Map();

/** 初始密码：登录后必须先改掉 */
const BOOTSTRAP_PASS = 'admin123';
const MIN_PASS_LEN = 8;

let creds = null;

/** ADMIN_AUTH=off 关闭登录，退回「仅本机」模式 */
export function authDisabled() {
  return process.env.ADMIN_AUTH === 'off';
}

function credPath() {
  return path.join(ROOT, 'secrets', 'admin.credentials');
}

function readFileCreds() {
  try {
    const j = JSON.parse(fs.readFileSync(credPath(), 'utf8'));
    if (j && j.user && j.pass) {
      return {
        user: String(j.user),
        pass: String(j.pass),
        must_change: j.must_change === true,
      };
    }
  } catch {}
  return null;
}

function writeFileCreds(user, pass, mustChange = false) {
  const p = credPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(
    p,
    JSON.stringify({ user, pass, must_change: mustChange }, null, 2),
    { mode: 0o600 },
  );
}

export function loadCredentials() {
  if (creds) return creds;

  const fromFile = readFileCreds();
  if (fromFile) {
    creds = { ...fromFile, generated: false, source: 'file' };
    return creds;
  }

  if (process.env.ADMIN_USER && process.env.ADMIN_PASS) {
    const user = process.env.ADMIN_USER;
    const pass = process.env.ADMIN_PASS;
    const mustChange = pass === BOOTSTRAP_PASS;
    writeFileCreds(user, pass, mustChange);
    creds = { user, pass, must_change: mustChange, generated: false, source: 'env' };
    return creds;
  }

  const user = process.env.ADMIN_USER || 'admin';
  const pass = crypto.randomBytes(9).toString('base64url');
  writeFileCreds(user, pass, true);
  creds = { user, pass, must_change: true, generated: true, source: 'generated' };
  return creds;
}

/** 是否还在用初始密码（未改密前禁止一切管理操作） */
export function mustChangePassword() {
  if (authDisabled()) return false;
  return loadCredentials().must_change === true;
}

function digest(s) {
  return crypto.createHash('sha256').update(String(s ?? ''), 'utf8').digest();
}

function verifyPassword(input) {
  const c = loadCredentials();
  return crypto.timingSafeEqual(digest(input), digest(c.pass));
}

/** 校验账号密码，成功返回会话 token，失败返回 null */
export function login(user, pass) {
  const c = loadCredentials();
  if (String(user ?? '') !== c.user) {
    // 仍走一次 hash，避免用响应时间区分「用户名错」与「密码错」
    verifyPassword(pass);
    return null;
  }
  if (!verifyPassword(pass)) return null;

  const token = crypto.randomBytes(24).toString('base64url');
  sessions.set(token, { user: c.user, exp: Date.now() + SESSION_TTL_MS });
  return token;
}

/** 新密码的基本约束；返回错误文案，null 表示通过 */
export function validateNewPassword(next, prev) {
  const s = String(next ?? '');
  if (s.length < MIN_PASS_LEN) return `密码至少 ${MIN_PASS_LEN} 位`;
  if (s.length > 200) return '密码过长';
  if (s === BOOTSTRAP_PASS) return '不能继续使用初始密码';
  if (prev != null && s === prev) return '新密码不能与当前密码相同';
  if (/^\d+$/.test(s)) return '密码不能是纯数字';
  return null;
}

/**
 * 改密：校验旧密码 → 写文件 → 刷新内存凭据 → 踢掉其它会话。
 * keepToken 传入当前会话，改完不用重新登录。
 * 返回 { ok: true } 或 { ok: false, error }
 */
export function changePassword({ oldPass, newPass, keepToken }) {
  const c = loadCredentials();
  if (!verifyPassword(oldPass)) return { ok: false, error: '当前密码不正确' };

  const invalid = validateNewPassword(newPass, c.pass);
  if (invalid) return { ok: false, error: invalid };

  writeFileCreds(c.user, String(newPass), false);
  creds = { ...c, pass: String(newPass), must_change: false, generated: false, source: 'file' };

  for (const [k] of sessions) if (k !== keepToken) sessions.delete(k);
  if (keepToken && sessions.has(keepToken)) {
    sessions.set(keepToken, { user: c.user, exp: Date.now() + SESSION_TTL_MS });
  }

  return { ok: true, user: c.user };
}

export function checkSession(token) {
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.exp <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return s;
}

export function logout(token) {
  if (token) sessions.delete(token);
}

export function sessionCount() {
  return sessions.size;
}

/** 启动日志用：不回显已存在的密码 */
export function describeAuth() {
  if (authDisabled()) return { enabled: false, user: null, source: 'off' };
  const c = loadCredentials();
  return {
    enabled: true,
    user: c.user,
    source: c.source,
    generated: c.generated,
    must_change: c.must_change === true,
    pass: c.generated ? c.pass : null,
  };
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of sessions) if (v.exp <= now) sessions.delete(k);
}, 10 * 60_000).unref?.();
