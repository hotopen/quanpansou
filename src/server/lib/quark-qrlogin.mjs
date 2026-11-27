/**
 * 夸克扫码登录（CDP 驱动）
 *
 * 思路：无头 Chromium 打开夸克首页（登录面板自带二维码）→ 定位二维码元素并裁剪 →
 * 前端展示 → 用户用夸克 App 扫码 → 轮询 Cookie，出现 __pus 即登录成功 → 写 secrets/quark.cookie
 *
 * 为什么这么做：夸克没有公开的「扫码换 Cookie」接口，只能走真实登录页。
 * 约束：依赖本机 Chromium；会话状态在内存，服务重启后需重新扫码。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.mjs';

const LOGIN_URL = 'https://pan.quark.cn/';
const CHROME_CANDIDATES = [
  path.join(process.env.LOCALAPPDATA || '', 'ms-playwright', 'chromium-1255', 'chrome-win64', 'chrome.exe'),
  path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  path.join(process.env.PROGRAMFILES || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
];

const SESSION_TTL_MS = 5 * 60_000;
const VIEW_W = 1280;
const VIEW_H = 900;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 当前扫码会话（单例：同时只允许一个扫码流程） */
let session = null;

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

export function qrLoginAvailable() {
  return Boolean(findChrome());
}

export function sessionState() {
  if (!session) return { active: false };
  return {
    active: true,
    state: session.state,
    expires_in_ms: Math.max(0, session.expiresAt - Date.now()),
    error: session.error || null,
  };
}

/* ------------------------------ CDP 最小客户端 ------------------------------ */

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      // 先分发事件监听（loadEventFired 之类）
      if (m.method && this.listeners.has(m.method)) {
        for (const fn of this.listeners.get(m.method)) {
          try { fn(m.params); } catch {}
        }
      }
      if (!m.id || !this.pending.has(m.id)) return;
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error)));
      else p.resolve(m.result);
    };
  }

  /** 一次性监听某个 CDP 事件 */
  once(method, timeoutMs = 20_000) {
    return new Promise(resolve => {
      const set = this.listeners.get(method) || new Set();
      const fn = params => {
        clearTimeout(timer);
        set.delete(fn);
        resolve(params);
      };
      const timer = setTimeout(() => {
        set.delete(fn);
        resolve(null);
      }, timeoutMs);
      set.add(fn);
      this.listeners.set(method, set);
    });
  }

  send(method, params = {}, sessionId, timeoutMs = 30_000) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} 超时`));
        }
      }, timeoutMs);
    });
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function connect(port) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) {
        const v = await r.json();
        const ws = new WebSocket(v.webSocketDebuggerUrl);
        await new Promise((res, rej) => {
          ws.onopen = res;
          ws.onerror = rej;
        });
        return new Cdp(ws);
      }
    } catch {}
    await sleep(250);
  }
  throw new Error('浏览器启动超时');
}

/* ------------------------------ 生命周期 ------------------------------ */

async function teardown(reason) {
  if (!session) return;
  const s = session;
  session = null;
  try { s.proc?.kill(); } catch {}
  try { s.cdp?.close(); } catch {}
  await sleep(300);
  try { fs.rmSync(s.profile, { recursive: true, force: true }); } catch {}
  if (reason) s.onDone?.(reason);
}

/**
 * 启动扫码：拉起无头浏览器，截二维码，返回 base64 PNG。
 * 之后前端轮询 sessionState()，成功后由 poll 写 Cookie。
 */
export async function startQrLogin() {
  if (session) return { ok: false, error: '已有扫码会话在进行，请先取消' };

  const chrome = findChrome();
  if (!chrome) return { ok: false, error: '未找到 Chromium / Chrome，无法发起扫码' };

  const port = 9400 + Math.floor(Math.random() * 200);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qp-qr-'));

  const proc = spawn(chrome, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    `--window-size=${VIEW_W},${VIEW_H}`,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  session = {
    state: 'starting',
    proc,
    profile,
    cdp: null,
    expiresAt: Date.now() + SESSION_TTL_MS,
    error: null,
  };

  try {
    const cdp = await connect(port);
    session.cdp = cdp;

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    session.targetId = targetId;
    session.sessionId = sessionId;

    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    // 桌面尺寸：登录面板在右侧，二维码是页面自带的
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: VIEW_W, height: VIEW_H, deviceScaleFactor: 2, mobile: false,
    }, sessionId);

    // 先挂 load 监听再导航，避免错过事件
    const loadP = cdp.once('Page.loadEventFired', 25_000);
    await cdp.send('Page.navigate', { url: LOGIN_URL }, sessionId);
    await loadP;

    // 夸克有两种登录面板：
    //  A. 检测到本机客户端已登录 → 显示「客户端已登录，点击可直接登录」+ 确认按钮（无二维码）
    //  B. 否则 → 显示扫码二维码
    // 先尝试点「确认登录」，点不到再去找二维码。
    await sleep(2500);
    const confirmed = await tryConfirmLogin(cdp, sessionId);
    if (confirmed) {
      session.state = 'waiting';
      session.mode = 'confirm';
      return { ok: true, mode: 'confirm', qr: null };
    }

    let qr = null;
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      qr = await captureQr(cdp, sessionId);
      if (qr) break;
    }
    if (!qr) throw new Error('既没有确认登录按钮，也没找到二维码');

    session.state = 'waiting';
    session.mode = 'qr';
    session.lastQr = qr;
    return { ok: true, mode: 'qr', qr };
  } catch (e) {
    const msg = e.message || '扫码启动失败';
    await teardown(msg);
    return { ok: false, error: msg };
  }
}

/**
 * 点击「确认登录」。
 *
 * 夸克在检测到本机客户端登录态时，弹窗里会显示头像 + 一个蓝色大按钮「确认登录」。
 * 页面上另有一处「点击可直接登录」的说明文字，必须避开 —— 只认尺寸够大、
 * 且文案精确等于「确认登录」的元素。
 * 返回 true 表示点击成功。
 */
async function tryConfirmLogin(cdp, sessionId) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        let best = null;
        for (const el of document.querySelectorAll('button, a, div, span')) {
          if ((el.textContent || '').trim() !== '确认登录') continue;
          // 只要叶子节点：内容精确等于「确认登录」，避免命中外层容器
          if (el.querySelector('*')) continue;
          const b = el.getBoundingClientRect();
          // 真正的按钮足够大（约 340x52），说明文字只有几十像素
          if (b.width < 120 || b.height < 30) continue;
          if (!best || b.width * b.height > best.w * best.h) {
            best = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), w: b.width, h: b.height };
          }
        }
        return best ? JSON.stringify(best) : null;
      })()
    `,
    returnByValue: true,
  }, sessionId);

  if (!r.result?.value) return false;
  const pos = JSON.parse(r.result.value);

  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 }, sessionId);
  await sleep(3000);
  return true;
}

/**
 * 定位二维码元素并只截那一块。
 * 夸克登录面板里的二维码是 canvas/svg，尺寸约 175px，取最大的正方形候选。
 */
async function captureQr(cdp, sessionId) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const out = [];
        for (const el of document.querySelectorAll('canvas, img, svg')) {
          const b = el.getBoundingClientRect();
          if (b.width < 100 || b.height < 100 || Math.abs(b.width - b.height) >= 40) continue;

          // canvas 要确认真的画了东西，否则截出来是空白
          if (el.tagName === 'CANVAS') {
            try {
              const ctx = el.getContext('2d');
              const d = ctx.getImageData(0, 0, el.width, el.height).data;
              let dark = 0;
              for (let i = 0; i < d.length; i += 4 * 16) {
                if (d[i] < 100 && d[i + 3] > 200) dark++;
              }
              if (dark < 20) continue;   // 还没画
            } catch { continue; }         // 跨域 canvas 读不了，跳过
          }
          out.push({ x: b.x, y: b.y, w: b.width, h: b.height });
        }
        if (!out.length) return null;
        out.sort((a, b) => (b.w * b.h) - (a.w * a.h));
        return out[0];
      })()
    `,
    returnByValue: true,
  }, sessionId);

  const box = r.result?.value;
  if (!box) return null;

  const pad = 8;
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad);
  const clip = {
    x,
    y,
    width: Math.min(VIEW_W - x, box.w + pad * 2),
    height: Math.min(VIEW_H - y, box.h + pad * 2),
    scale: 1,
  };

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip }, sessionId, 8000);
  return `data:image/png;base64,${shot.data}`;
}

/**
 * 轮询登录结果。成功时把 Cookie 写盘并返回 { ok, keys }。
 * 由前端每秒调用一次。
 */
export async function pollQrLogin() {
  if (!session) return { ok: false, state: 'idle' };

  // 防重入：上一次轮询还没结束就跳过，避免 CDP 被并发挤爆
  if (session.polling) return { ok: false, state: 'waiting' };
  session.polling = true;

  try {
    return await pollInner();
  } finally {
    if (session) session.polling = false;
  }
}

async function pollInner() {
  if (Date.now() > session.expiresAt) {
    await teardown('二维码已过期，请重新发起');
    return { ok: false, state: 'expired', error: '二维码已过期' };
  }

  const { cdp, sessionId } = session;

  try {
    // 先查 Cookie —— 这是唯一决定成败的东西，且只要 1ms
    const { cookies } = await cdp.send('Network.getAllCookies', {}, sessionId);
    const own = cookies.filter(c => /(^|\.)quark\.cn$/.test(c.domain) || /(^|\.)uc\.cn$/.test(c.domain));
    const map = new Map(own.map(c => [c.name, c.value]));

    const pus = map.get('__pus');
    // __puus 不是每次都有：客户端确认登录这条路径只发 __pus。
    // 判定标准放宽为「有 __pus 且 ≥ 3 项」，避免误判失败。
    if (pus && map.size >= 3) {
      const header = [...map].map(([k, v]) => `${k}=${v}`).join('; ');
      fs.mkdirSync(path.dirname(config.quarkCookiePath), { recursive: true });
      fs.writeFileSync(config.quarkCookiePath, header, { mode: 0o600 });

      session.state = 'success';
      const keys = [...map.keys()];
      await teardown(null);
      const { loadCookie } = await import('./quark-web.mjs');
      loadCookie();
      return { ok: true, state: 'success', keys };
    }

    // 没登录成功就返回等待。
    // 不在这里截图：captureScreenshot 会阻塞 CDP，一旦卡住整个会话就废了。
    // 二维码刷新交给前端重新点「扫码登录」（重建会话，3 秒内出新码）。
    return { ok: false, state: 'waiting' };
  } catch (e) {
    const msg = e.message || '轮询失败';
    await teardown(msg);
    return { ok: false, state: 'error', error: msg };
  }
}

export async function cancelQrLogin() {
  await teardown(null);
  return { ok: true };
}
