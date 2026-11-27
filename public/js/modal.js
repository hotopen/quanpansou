/** 资源详情弹层：三阶段进度 → 分享结果 → 10 分钟展示倒计时 */

import { acquire } from './api.js';
import { cloudName } from './icons.js';
import { escapeHtml, copyText } from './util.js';
import { toast } from './toast.js';

const STAGES = ['验证链接', '获取文件', '生成分享'];
const STAGE_TEXT = ['正在验证链接…', '正在转存到网盘…', '正在生成分享链接…', '分享已就绪'];

// 每个阶段的进度上限与爬升时间常数：条形图只在本阶段内缓慢逼近上限，
// 阶段切换只由后端真实 stage 驱动，前端绝不让进度抢跑。
const STAGE_RANGE = [[4, 18], [18, 48], [48, 86]];
const STAGE_TAU = [4000, 9000, 4000];

let ctx = null;
let tickTimer = null;
let countdownTimer = null;
let leftSeconds = 0;
let stage = 0;
let stageAt = 0;
let runStartedAt = 0;
let queued = false;
let subBase = '';

const modalEl = () => document.getElementById('transferModal');
const bodyEl = () => document.getElementById('transferBody');

export function initModal() {
  const modal = modalEl();
  if (!modal) return;

  document.getElementById('transferClose')?.addEventListener('click', close);

  modal.addEventListener('click', e => {
    if (e.target === modal) close();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.hidden) close();
  });

  document.addEventListener('click', async e => {
    const btn = e.target.closest('[data-act]');
    if (!btn || !modal.contains(btn)) return;

    const act = btn.dataset.act;
    if (act === 'copy-link') {
      await safeCopy(btn.dataset.text || '');
    } else if (act === 'copy-pwd') {
      await safeCopy(btn.dataset.text || '');
    } else if (act === 'copy-all') {
      const link = btn.dataset.link || '';
      const pwd = btn.dataset.pwd || '';
      await safeCopy(pwd ? `链接：${link}\n提取码：${pwd}` : link);
    } else if (act === 'reopen') {
      if (ctx?.link) { close(); openModal(ctx.link); }
    } else if (act === 'retry') {
      if (ctx?.link) run(ctx.link);
    }
  });
}

async function safeCopy(text) {
  if (!text) return;
  try {
    await copyText(text);
    toast('已复制');
  } catch {
    toast('复制失败，请手动选择');
  }
}

export function openModal(link) {
  if (!link) return;
  stopTimers();
  ctx = { link };
  const modal = modalEl();
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  const box = modal.querySelector('.transfer-modal-box');
  if (box) box.scrollTop = 0; // 复用时回到顶部
  run(link);
}

function close() {
  stopTimers();
  const modal = modalEl();
  if (modal) modal.hidden = true;
  document.body.style.overflow = '';
  ctx = null;
}

function stopTimers() {
  clearInterval(tickTimer);
  clearInterval(countdownTimer);
  tickTimer = null;
  countdownTimer = null;
}

function stagesHtml(active) {
  return STAGES.map((label, i) => {
    const cls = i < active ? 'done' : i === active ? 'active' : '';
    return `<div class="tp-stage ${cls}"><b>${i < active ? '✓' : i + 1}</b><span>${label}</span></div>`;
  }).join('');
}

function progressHtml(link) {
  return `
    <div class="tp-status">
      <div class="tp-spinner"><span></span><span></span><span></span></div>
      <div class="tp-text" id="tpText">正在验证链接…</div>
      <div class="tp-sub" id="tpSub">${escapeHtml(cloudName(link.disk_type))} · 已用 0 秒</div>
    </div>
    <div class="tp-bar"><i id="tpBar" style="width:4%"></i></div>
    <div class="tp-stages" id="tpStages">${stagesHtml(0)}</div>`;
}

/** 进度条只在本阶段区间内缓慢逼近上限，真正的阶段推进靠后端 stage */
function paintBar() {
  const bar = document.getElementById('tpBar');
  const sub = document.getElementById('tpSub');
  if (!bar) return;

  const now = Date.now();
  let pct;
  if (stage >= 3) {
    pct = 100;
  } else if (queued || stage < 0) {
    pct = Math.min(10, 4 + (now - runStartedAt) / 6000);
  } else {
    const i = Math.min(stage, 2);
    const [from, to] = STAGE_RANGE[i];
    pct = from + (to - from) * (1 - Math.exp(-(now - stageAt) / STAGE_TAU[i]));
  }
  bar.style.width = `${Math.min(100, pct).toFixed(1)}%`;
  if (sub) sub.textContent = `${subBase} · 已用 ${Math.floor((now - runStartedAt) / 1000)} 秒`;
}

function paintStage() {
  const text = document.getElementById('tpText');
  const stages = document.getElementById('tpStages');
  if (text) text.textContent = STAGE_TEXT[Math.min(Math.max(stage, 0), 3)];
  if (stages) stages.innerHTML = stagesHtml(stage);
}

function run(link) {
  const body = bodyEl();
  body.innerHTML = progressHtml(link);
  runStartedAt = Date.now();
  stage = 0;
  stageAt = runStartedAt;
  queued = false;
  subBase = cloudName(link.disk_type);

  // 每 200ms 重算一次条宽：阶段内渐近爬升，阶段切换时才跳一段
  tickTimer = setInterval(paintBar, 200);

  acquire(link, {
    onStage: (s, info) => {
      if (!ctx) return;

      // 排队中：只在真的排了一会儿才改文案，避免一闪而过
      if (info?.queued) {
        if (!queued && Date.now() - runStartedAt > 1200) {
          queued = true;
          const t = document.getElementById('tpText');
          if (t) t.textContent = '排队中，等待转存…';
          paintBar();
        }
        return;
      }

      if (queued) { queued = false; paintStage(); }
      if (s > stage) {
        stage = s;
        stageAt = Date.now();
        paintStage();
        paintBar();
      }
    },
  }).then(res => {
    clearInterval(tickTimer);
    tickTimer = null;
    // 不假装 100%：真拿到结果才切视图（120ms 内完成，避免闪跳）
    setTimeout(() => {
      if (!ctx) return;
      renderResult(link, res);
    }, 120);
  }).catch(err => {
    clearInterval(tickTimer);
    tickTimer = null;
    if (!ctx) return;
    renderError(err.message || '获取失败，请稍后重试', link);
  });
}

function renderResult(link, res) {
  const body = bodyEl();
  const url = res.share_url || '';
  const pwd = res.passcode || '';
  const degraded = res.mode === 'degraded';
  const direct = res.mode === 'direct';
  const owned = !degraded && !direct;
  leftSeconds = Number(res.display_ttl_seconds) || 600;

  const title = degraded ? '已为你提供原始链接' : direct ? '原始链接' : '分享已生成';

  body.innerHTML = `
    <div class="tp-result-title">${title}</div>

    ${owned ? `
    <div class="tp-countdown" id="tpCountdown">
      <span class="dot"></span>
      <span>链接展示剩余 <strong id="tpClock">10:00</strong></span>
    </div>` : ''}

    <div class="tp-row">
      <div class="k">网盘</div>
      <span style="font-size:13px;color:#4b5563">${escapeHtml(cloudName(link.disk_type))}</span>
    </div>

    <div class="tp-row">
      <div class="k">分享链接</div>
      <a class="tp-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>
    </div>
    <div class="tp-row">
      <div class="k">操作</div>
      <button class="tp-mini" data-act="copy-link" data-text="${escapeHtml(url)}">
        <svg class="ic"><use href="#i-copy"/></svg> 复制链接
      </button>
      <a class="tp-mini" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">
        <svg class="ic"><use href="#i-open"/></svg> 打开
      </a>
    </div>

    ${pwd ? `
    <div class="tp-row">
      <div class="k">提取码</div>
      <span class="tp-pwd">${escapeHtml(pwd)}</span>
      <button class="tp-mini" data-act="copy-pwd" data-text="${escapeHtml(pwd)}">
        <svg class="ic"><use href="#i-copy"/></svg> 复制
      </button>
    </div>` : ''}

    <button class="tp-copy-all" data-act="copy-all" data-link="${escapeHtml(url)}" data-pwd="${escapeHtml(pwd)}">
      一键复制${pwd ? '链接和提取码' : '链接'}
    </button>

    ${owned && !res.demo ? `
    <div class="tp-qr">
      <div class="tp-qr-box">
        <img class="tp-qr-img" src="/api/qr.png?data=${encodeURIComponent(url)}&size=300"
             alt="扫码打开分享" width="150" height="150" loading="lazy">
      </div>
      <div class="tp-qr-hint">手机扫码直接打开分享</div>
    </div>` : ''}

    ${degraded ? `
    <div class="tp-warn">
      <svg class="ic"><use href="#i-warn"/></svg>
      <div>${escapeHtml(res.message || '当前繁忙，已为你提供原始链接')}</div>
    </div>` : ''}

    ${res.demo ? `
    <div class="tp-warn">
      <svg class="ic"><use href="#i-warn"/></svg>
      <div>演示链接由前端生成，打开后为空。</div>
    </div>` : ''}

    <div style="display:flex;gap:10px;margin-top:14px">
      <button class="btn-primary" style="flex:1;padding:9px 0" data-act="reopen">重新获取</button>
      <button class="btn-primary" style="flex:1;padding:9px 0" id="tpDone">完成</button>
    </div>
  `;

  document.getElementById('tpDone')?.addEventListener('click', close);
  if (owned) startCountdown();
}

function startCountdown() {
  const clock = document.getElementById('tpClock');
  const box = document.getElementById('tpCountdown');
  if (!clock) return;

  const render = () => {
    const m = Math.floor(leftSeconds / 60);
    const s = leftSeconds % 60;
    clock.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };
  render();

  countdownTimer = setInterval(() => {
    leftSeconds -= 1;
    if (leftSeconds <= 0) {
      clearInterval(countdownTimer);
      if (box) {
        box.innerHTML = '<span class="dot" style="animation:none;background:#9ca3af"></span><span>本次展示已到期，可重新获取</span>';
      }
      return;
    }
    render();
  }, 1000);
}

function renderError(msg, link) {
  const body = bodyEl();
  const raw = link?.source_url || link?.url || '';
  const rawPwd = link?.password || '';

  body.innerHTML = `
    <div class="tp-error">${escapeHtml(msg)}</div>
    <div style="display:flex;gap:10px;margin-top:16px">
      <button class="btn-primary" style="flex:1;padding:9px 0" data-act="retry">重试</button>
      <button class="btn-primary" style="flex:1;padding:9px 0" id="tpClose2">关闭</button>
    </div>
    ${raw ? `
    <button class="tp-copy-all" data-act="copy-all" data-link="${escapeHtml(raw)}" data-pwd="${escapeHtml(rawPwd)}">
      复制原始链接${rawPwd ? '和提取码' : ''}
    </button>` : ''}
    <div class="tp-warn">
      <svg class="ic"><use href="#i-warn"/></svg>
      <div>如果多次失败，可以换一条同资源的其他链接。</div>
    </div>`;
  document.getElementById('tpClose2')?.addEventListener('click', close);
  if (link?._state === 'bad') toast('该资源已失效');
}