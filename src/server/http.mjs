/** HTTP：路由、JSON、限流、静态文件 */

import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR, config } from './config.mjs';
import { authDisabled, checkSession, mustChangePassword } from './lib/auth.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const MAX_BODY = 1 << 20; // 1MB

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

export function ok(res, data = {}) {
  sendJson(res, 200, { code: 0, msg: 'ok', data });
}

export function fail(res, code, msg, data = null) {
  sendJson(res, 200, { code, msg, data });
}

export function badRequest(res, msg = '参数错误') {
  sendJson(res, 400, { code: 4001, msg, data: null });
}

function ipOf(req) {
  // 只有 TRUST_PROXY=1 才读转发头，否则一律用 socket 地址（防伪造）
  if (config.trustProxy) {
    // cf-connecting-ip 由 Cloudflare 边缘覆写，客户端自己填的会被丢弃
    const cf = String(req.headers['cf-connecting-ip'] || '').trim();
    if (cf) return cf;
    const xff = String(req.headers['x-forwarded-for'] || '')
      .split(',').map(s => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1]; // 取最后一跳，不是第一跳
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function isLocalIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function parseCookies(req) {
  const raw = String(req.headers.cookie || '');
  const out = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

export function adminSession(req) {
  const token = parseCookies(req).qp_admin;
  if (!token) return null;
  const s = checkSession(token);
  return s ? { token, user: s.user, exp: s.exp } : null;
}

const COOKIE_ATTRS = `Path=/; HttpOnly; SameSite=Lax${config.cookieSecure ? '; Secure' : ''}`;

export function setAdminCookie(res, token, maxAgeSec = 24 * 3600) {
  res.setHeader('Set-Cookie', `qp_admin=${encodeURIComponent(token)}; ${COOKIE_ATTRS}; Max-Age=${maxAgeSec}`);
}

export function clearAdminCookie(res) {
  res.setHeader('Set-Cookie', `qp_admin=; ${COOKIE_ATTRS}; Max-Age=0`);
}

/**
 * 管理接口鉴权：
 * - ADMIN_AUTH=off → 仅本机（兼容旧部署）
 * - 默认 → 账号密码登录（Cookie 会话）；脚本可用 Bearer ADMIN_TOKEN
 * - 仍在用初始密码时，只放行「会话 / 改密 / 登出」三个端点
 */
const MUST_CHANGE_EXEMPT = new Set([
  '/api/admin/session',
  '/api/admin/password',
  '/api/admin/logout',
]);

export function checkAdminAuth(req, pathname = '') {
  if (authDisabled()) {
    if (!isLocalIp(ipOf(req))) {
      return { code: 4003, msg: '管理接口仅允许本机访问（ADMIN_AUTH=off）', data: null };
    }
    return null;
  }

  if (adminSession(req)) {
    if (mustChangePassword() && !MUST_CHANGE_EXEMPT.has(pathname)) {
      return {
        code: 4003,
        msg: '请先修改初始密码',
        data: { must_change_password: true },
      };
    }
    return null;
  }

  const token = config.adminToken;
  if (token) {
    const authz = String(req.headers.authorization || '');
    if (authz === `Bearer ${token}`) return null;
  }

  return { code: 4003, msg: '请先登录管理后台', data: null };
}

/** 滑动窗口限流。返回 false 表示超限。 */
const rateMap = new Map();

export function hitRate(key, max, windowMs) {
  const now = Date.now();
  let b = rateMap.get(key);
  if (!b || b.reset <= now) {
    b = { count: 0, reset: now + windowMs };
    rateMap.set(key, b);
  }
  b.count += 1;
  return b.count <= max;
}

// 定期清理限流表，避免无限增长
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateMap) if (b.reset <= now) rateMap.delete(k);
}, 60_000).unref?.();

function compile(pattern) {
  const keys = [];
  // 先转义正则元字符（如 /api/qr.png 的点），再把 :param 还原为捕获组
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    '^' + escaped.replace(/\/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, k) => {
      keys.push(k);
      return '/([^/]+)';
    }) + '$'
  );
  return { re, keys };
}

export function createApp({ routes = [], options = {} } = {}) {
  const compiled = routes.map(r => ({ ...r, ...compile(r.path) }));
  const windowMs = options.rateWindowMs || 60_000;

  return async function handle(req, res) {
    const started = Date.now();
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      return badRequest(res, '非法 URL');
    }

    const pathname = decodeURIComponent(url.pathname);

    // API
    if (pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        });
        return res.end();
      }

      let matched = null;
      let params = {};
      for (const r of compiled) {
        if (r.method !== req.method) continue;
        const m = pathname.match(r.re);
        if (!m) continue;
        matched = r;
        r.keys.forEach((k, i) => { params[k] = m[i + 1]; });
        break;
      }

      if (!matched) return sendJson(res, 404, { code: 4004, msg: '接口不存在', data: null });

      if (matched.auth === 'admin') {
        const deny = checkAdminAuth(req, pathname);
        if (deny) return sendJson(res, 401, deny);
      }

      const limit = matched.limit || { max: 0 };
      if (limit.max) {
        const key = `${ipOf(req)}|${matched.path}`;
        if (!hitRate(key, limit.max, limit.windowMs || windowMs)) {
          return sendJson(res, 200, {
            code: 2006,
            msg: '请求过于频繁，请稍后再试',
            data: { retry_after_ms: 30_000 },
          });
        }
      }

      let body = null;
      if (req.method === 'POST' || req.method === 'PUT') {
        try {
          body = await readJson(req);
        } catch (e) {
          return badRequest(res, e.message || '请求体解析失败');
        }
      }

      try {
        const out = await matched.handler({ req, res, params, body, url, ip: ipOf(req), session: adminSession(req) });
        if (out !== undefined && !res.writableEnded) {
          if (out && typeof out === 'object' && 'code' in out) sendJson(res, 200, out);
          else ok(res, out);
        }
      } catch (e) {
        console.error(`[api] ${req.method} ${pathname} 失败：`, e);
        if (!res.writableEnded) {
          fail(res, e.code || 5000, e.publicMessage || '服务内部错误，请稍后重试');
        }
      }

      if (!res.writableEnded) res.end();
      const ms = Date.now() - started;
      if (ms > 800) console.log(`[slow] ${req.method} ${pathname} ${ms}ms`);
      return;
    }

    // 静态文件
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return badRequest(res, '不支持的请求方法');
    }

    let rel = pathname === '/' ? '/index.html' : pathname;
    const filePath = path.resolve(PUBLIC_DIR, '.' + rel);

    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      // 只有图片/字体可以缓存；html/js/css 每次回源，改完刷新就能看到
      const cacheable = ext === '.png' || ext === '.jpg' || ext === '.svg' || ext === '.ico' || ext === '.woff2';
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': cacheable ? 'public, max-age=3600' : 'no-cache',
      };
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath).pipe(res);
    });
  };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}