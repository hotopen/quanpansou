/**
 * 官方 Skill 授权码登录
 *
 * 走官方 CLI：`login --token <agent_auth_code>`
 * 授权码从浏览器授权后跳转 URL 的 `code` 参数里取。
 *
 * 注意：这里只封装「提交授权码」和「登出」。
 * 浏览器 OAuth 那条路（`login` 无参）会阻塞并弹窗，不适合常驻服务，故不提供。
 */

import { spawn } from 'node:child_process';
import { cliPath, QuarkError } from './quark.mjs';

/**
 * 授权码获取指引。
 *
 * 为什么不在后台放一个「打开授权页」的链接：直接裸开
 * https://pan.quark.cn/account/authorize 拿不到 code —— 那个地址要靠 CLI 的本地
 * OAuth 回调服务配合才会带出 code 参数，单独打开只会看到空白/报错页。
 * 授权码只能在夸克网盘 App 的「登录授权管理」里手动取。
 */
export const AUTH_GUIDE = {
  app_path: '夸克网盘 App → 我的 → 登录授权管理 → 其他AI助手授权',
  ttl_min: 10,
  steps: [
    '在手机上打开「夸克网盘 App」（或夸克 App → 网盘）。',
    '进入「我的 → 登录授权管理 → 其他AI助手授权」（部分版本显示为「网盘 Skill 授权」）。',
    '找到本机对应的那条授权记录，点进去按提示完成授权 / 重新授权。',
    '把页面上给出的授权码（形如 CAC-xxxxxxxx…）整段复制。',
    '回到这里粘贴到下方输入框，点「提交授权码」。',
  ],
  note: '过期需回到 App 重新获取；提交成功后授权长期保持，不需要重复登录。',
};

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

function runCli(args, { timeoutMs = 60_000, sessionInput = '登录夸克网盘账号' } = {}) {
  return new Promise((resolve, reject) => {
    const argv = [
      cliPath, ...args,
      '--session-input', sessionInput,
      '--session-id', sessionId(),
    ];

    let child;
    try {
      child = spawn(process.execPath, argv, {
        env: { ...process.env, CLAUDECODE: '1' },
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

/**
 * 用授权码登录。
 * 成功返回 { ok, nickname, vip, vipUrl }，失败抛带可读文案的 QuarkError。
 */
export async function loginWithToken(token) {
  const t = String(token || '').trim();
  if (!t) throw new QuarkError(4001, '授权码不能为空');
  if (t.length > 2000) {
    throw new QuarkError(4001, '授权码过长，请确认粘贴的是完整 URL 里的 code 参数');
  }

  let res;
  try {
    res = await runCli(['login', '--token', t], {
      timeoutMs: 90_000,
      sessionInput: '用授权码登录夸克网盘',
    });
  } catch (e) {
    // 登录场景的错误文案要贴合「授权」，不要复用转存失败那套
    const msg = String(e.message || '');
    if (e.code === -118) throw new QuarkError(-118, '当前账号授权仍然有效，如需换号请先解除授权');
    if (/授权码|code|token|无效|过期/i.test(msg) || e.reason === 'bad_auth_code') {
      throw new QuarkError(4001, '授权码无效或已过期，请重新从授权页获取');
    }
    if (e.reason === 'unbound') {
      throw new QuarkError(-1408, '授权未完成，请确认已在授权页点击同意');
    }
    throw new QuarkError(e.code || 5000, msg || '授权失败，请稍后重试');
  }

  const d = res.data || {};
  return {
    ok: true,
    status: d.status || '',
    msg: res.msg || '授权成功',
    nickname: d.userInfo?.nickname || d.nickname || '',
    vip: d.vipInfo?.vipType || '',
    vipUrl: d.skill_vip_url || '',
  };
}

/** 取消授权（返回解绑地址，需在夸克 App 内打开） */
export async function revokeAuth() {
  const res = await runCli(['unauthorize'], {
    timeoutMs: 60_000,
    sessionInput: '解除夸克网盘授权',
  });
  const d = res.data || {};
  return {
    ok: true,
    msg: res.msg || '',
    revokeUrl: d.revokeUrl || '',
  };
}
