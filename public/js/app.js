/** 应用入口：视图状态机、搜索、Tab、事件委托、轨道初始化 */

import { search, checkLinks } from './api.js';
import { iconUrl, cloudName } from './icons.js';
import { escapeHtml, copyText, pushHistory, getHistory } from './util.js';
import {
  renderMeta, renderTabs, availableTabs, renderPanel, renderEmpty, renderError,
  getPanelLinks, refreshLinkState,
} from './render.js';
import { initSuggestBox } from './suggest.js';
import { initModal, openModal } from './modal.js';
import { toast } from './toast.js';

const $ = id => document.getElementById(id);

const el = {
  body: document.body,
  brand: $('brand'),
  homeLink: $('homeLink'),
  topbar: $('topbar'),
  form: $('searchForm'),
  input: $('searchInput'),
  clear: $('searchClear'),
  btn: document.querySelector('.search-btn'),
  btnIcon: document.querySelector('.search-btn .icon'),
  loader: document.querySelector('.search-btn .loader'),
  orbit: $('orbit'),
  loading: $('searchLoading'),
  resultMain: $('resultMain'),
  meta: $('resultMeta'),
  tabbar: $('tabbar'),
  tabpanel: $('tabpanel'),
  suggest: $('suggestBox'),
};

const state = {
  kw: '',
  data: null,
  active: '',
  seq: 0,
};

let suggestCtl = null;

/* ------------------------------------------------------------------ 图标 */

function hydrateIcons() {
  document.querySelectorAll('i.icon').forEach(node => {
    const cls = [...node.classList].find(c => c.startsWith('icon-'));
    if (!cls) return;
    const id = `i-${cls.slice(5)}`;
    if (!document.getElementById(id)) return;
    node.innerHTML = `<svg class="ic" style="width:100%;height:100%"><use href="#${id}"/></svg>`;
  });
}

/* ------------------------------------------------------------------ 轨道 */

const RING_1 = ['quark', 'xunlei', 'baidu', 'uc', 'mobile', 'tianyi'];
const RING_2 = ['123', '115', 'magnet', 'aliyun', 'ed2k', 'guangya'];
const LOADING_IDS = ['baidu', 'xunlei', 'uc', 'quark', 'mobile', 'tianyi', '123', '115', 'magnet', 'aliyun', 'ed2k'];

function fillRing(node, ids) {
  if (!node) return;
  node.innerHTML = ids.map((id, i) => {
    const pos = i * 60;
    return `<div class="orbit-item pos-${pos}" title="${escapeHtml(cloudName(id))}">
      <span class="fb"><img src="${iconUrl(id)}" alt="${escapeHtml(cloudName(id))}" draggable="false"></span>
    </div>`;
  }).join('');
}

function initOrbit() {
  fillRing($('ring1'), RING_1);
  fillRing($('ring2'), RING_2);

  const box = $('loadingBox');
  if (box) {
    const ids = [...LOADING_IDS, ...LOADING_IDS];
    box.innerHTML = ids.map(id => `<div class="loading-dot"><img src="${iconUrl(id)}" alt=""></div>`).join('');
  }
}

/* ------------------------------------------------------------------ 视图 */

function setView(view) {
  el.body.className = view === 'home' ? 'page-home' : view === 'searching' ? 'page-searching' : 'page-result';
  el.brand?.classList.toggle('shrink', view !== 'home');
  if (el.orbit) el.orbit.hidden = view !== 'home';
  if (el.loading) el.loading.hidden = view !== 'searching';
  if (el.resultMain) el.resultMain.hidden = view !== 'result';

  const busy = view === 'searching';
  if (el.btnIcon) el.btnIcon.style.display = busy ? 'none' : '';
  if (el.loader) el.loader.hidden = !busy;
  if (el.btn) el.btn.disabled = busy;

  if (view !== 'home') suggestCtl?.close();
}

function updateClearBtn() {
  if (!el.clear || !el.input) return;
  el.clear.hidden = !el.input.value.trim();
}

/** 回到首页：原地切换，不整页刷新 */
function goHome() {
  if (el.body.classList.contains('page-home')) return;

  state.seq += 1; // 让在途搜索作废
  state.kw = '';
  state.data = null;
  state.active = '';
  clearTimeout(checkTimer);

  el.meta.innerHTML = '';
  el.tabbar.innerHTML = '';
  el.tabbar.classList.remove('fade-left', 'fade-right');
  el.tabpanel.innerHTML = '';

  setView('home');

  // 只摘掉搜索相关参数，保留 ?mock= 之类的调试开关
  const url = new URL(location.href);
  url.searchParams.delete('q');
  url.searchParams.delete('open');
  url.searchParams.delete('rid');
  history.replaceState(null, '', url);

  window.scrollTo(0, 0);
}

/** 搜索框与 Tab 条右侧渐隐：只有真溢出时才提示可横向滚动 */
function syncTabFade() {
  const box = el.tabbar?.querySelector('.tab-box');
  if (!box) return;
  const left = box.scrollLeft > 4;
  const right = box.scrollWidth - box.scrollLeft - box.clientWidth > 4;
  el.tabbar.classList.toggle('fade-left', left);
  el.tabbar.classList.toggle('fade-right', right);
}

/* ------------------------------------------------------------------ 搜索 */

async function doSearch(kw, { fromUrl = false } = {}) {
  const q = String(kw || '').trim();
  if (!q) {
    toast('请输入关键词');
    el.input?.focus();
    return;
  }

  state.kw = q;
  state.seq += 1;
  const seq = state.seq;

  pushHistory(q);
  el.input?.blur(); // 先收键盘，避免回车/点击后页面跟着软键盘位移
  setView('searching');
  window.scrollTo(0, 0);

  if (!fromUrl) {
    const url = new URL(location.href);
    url.searchParams.set('q', q);
    url.searchParams.delete('open');
    url.searchParams.delete('rid');
    history.replaceState(null, '', url);
  }

  try {
    const data = await search({ kw: q });
    if (seq !== state.seq) return;
    state.data = data;
    renderResults(data);
  } catch (err) {
    if (seq !== state.seq) return;
    setView('result');
    renderError(el.tabbar, el.tabpanel, err.message || '搜索失败');
    el.meta.innerHTML = '';
  }
}

function renderResults(data) {
  setView('result');
  renderMeta(el.meta, data.total, data.dropped);

  if (!data.total) {
    renderEmpty(el.tabbar, el.tabpanel, data.hidden_total || 0);
    return;
  }

  const tabs = availableTabs(data.merged_by_type);
  if (!tabs.length) {
    renderEmpty(el.tabbar, el.tabpanel, data.hidden_total || 0);
    return;
  }
  state.active = tabs[0];
  renderTabs(el.tabbar, data.merged_by_type, state.active);
  renderPanel(el.tabpanel, data.merged_by_type[state.active] || [], state.active);
  syncTabFade();
  scheduleStateCheck();

  // 调试：?q=xxx&rid=25 直接打开指定资源（须在该关键词结果里）
  const rid = Number(new URLSearchParams(location.search).get('rid'));
  if (rid > 0) {
    const hit = Object.values(data.merged_by_type).flat().find(x => x.id === rid);
    if (hit) {
      if (hit.disk_type && hit.disk_type !== state.active) {
        state.active = hit.disk_type;
        renderTabs(el.tabbar, data.merged_by_type, hit.disk_type);
        renderPanel(el.tabpanel, data.merged_by_type[hit.disk_type] || [], hit.disk_type);
      }
      setTimeout(() => openModal(hit), 500);
      return;
    }
  }

  // 调试/演示：?q=xxx&open=1 自动打开第一条详情
  if (new URLSearchParams(location.search).get('open') === '1') {
    setTimeout(() => {
      const first = getPanelLinks()[0];
      if (first) openModal(first);
    }, 500);
  }
}

function switchTab(type) {
  if (!type || type === state.active) return;
  state.active = type;
  renderTabs(el.tabbar, state.data.merged_by_type, state.active);
  renderPanel(el.tabpanel, state.data.merged_by_type[type] || [], type);
  syncTabFade();
  el.tabbar.querySelector('.tab-item.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  scheduleStateCheck();
}

/* -------------------------------------------------------------- 链接检测 */

/** 本次会话已请求过检测的资源 id，避免切换 Tab / 重渲染时重复探测 */
const checkedIds = new Set();

let checkTimer = null;

function scheduleStateCheck() {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(checkVisibleStates, 350);
}

/**
 * 只检测当前面板里「待检测」的前几条。
 * 逐个标 checking → 结果回来再标 ok/bad/uncertain，不让用户误以为全都验证过。
 */
async function checkVisibleStates() {
  const items = [...el.tabpanel.querySelectorAll('.link-item[data-rid]')]
    .filter(li => li.dataset.state === 'pending' && li.dataset.rid && li.dataset.type === 'quark')
    .filter(li => !checkedIds.has(Number(li.dataset.rid)))
    .slice(0, 5);

  if (!items.length) return;
  items.forEach(li => refreshLinkState(li, 'checking'));

  const ids = items.map(li => Number(li.dataset.rid));
  ids.forEach(id => checkedIds.add(id));

  const list = await checkLinks(ids.map(id => ({ id })));
  const byId = new Map(list.map(x => [x.id, x]));

  // 结论写回数据层：切 Tab 重建 DOM 后不会退回「待检测」（该 id 已算检测过）
  for (const it of Object.values(state.data?.merged_by_type || {}).flat()) {
    const r = byId.get(Number(it.id));
    if (r) it._state = r.state || 'uncertain';
  }

  // 刷新当前面板里的对应节点（请求期间可能已因切 Tab 被重建）
  el.tabpanel.querySelectorAll('.link-item[data-rid]').forEach(li => {
    const r = byId.get(Number(li.dataset.rid));
    if (r) refreshLinkState(li, r.state || 'uncertain');
  });
}

/* ------------------------------------------------------------------ 事件 */

/* 统一提交入口：400ms 内重复触发只算一次（pointerup 与 click 可能同时来） */
let lastSubmitAt = 0;
function submitSearch() {
  const now = Date.now();
  if (now - lastSubmitAt < 400) return;
  lastSubmitAt = now;
  doSearch(el.input?.value);
}

function bindEvents() {
  el.input?.addEventListener('input', updateClearBtn);

  el.clear?.addEventListener('pointerdown', e => e.preventDefault()); // 别让输入框失焦
  el.clear?.addEventListener('click', () => {
    if (!el.input) return;
    el.input.value = '';
    updateClearBtn();
    el.input.focus();
  });

  el.form?.addEventListener('submit', e => {
    e.preventDefault();
    submitSearch();
  });

  // 按下就锁定指针：即使按下后布局有位移，抬起仍算在按钮上（手机端"点了没反应"的根因）
  let btnArmed = false;
  el.btn?.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    btnArmed = true;
    try { el.btn.setPointerCapture(e.pointerId); } catch {}
  });
  el.btn?.addEventListener('pointerup', e => {
    if (!btnArmed) return;
    btnArmed = false;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    submitSearch();
  });
  el.btn?.addEventListener('pointercancel', () => { btnArmed = false; });

  el.homeLink?.addEventListener('click', e => {
    e.preventDefault();
    goHome();
  });

  el.tabbar?.addEventListener('click', e => {
    const item = e.target.closest('.tab-item');
    if (item) switchTab(item.dataset.type);
  });

  // 键盘：Enter/空格切 Tab，左右方向键在当前 Tab 之间移动
  el.tabbar?.addEventListener('keydown', e => {
    const item = e.target.closest('.tab-item');
    if (!item) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      switchTab(item.dataset.type);
      return;
    }
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const items = [...el.tabbar.querySelectorAll('.tab-item')];
    const i = items.indexOf(item);
    const next = items[(i + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length];
    if (!next) return;
    switchTab(next.dataset.type);
    el.tabbar.querySelector('.tab-item.active')?.focus({ preventScroll: true });
  });

  el.tabbar?.addEventListener('scroll', syncTabFade, true);
  window.addEventListener('resize', syncTabFade);

  el.tabpanel?.addEventListener('click', async e => {
    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;

    const act = actEl.dataset.act;

    if (act === 'retry') {
      doSearch(state.kw);
      return;
    }

    if (act === 'copy') {
      const link = getPanelLinks()[Number(actEl.dataset.idx)];
      if (!link) return;
      try { await copyText(link.url); toast('磁力/电驴链接已复制'); }
      catch { toast('复制失败'); }
      return;
    }

    if (act === 'open') {
      const link = getPanelLinks()[Number(actEl.dataset.idx)];
      if (!link) return;
      openModal(link);
    }
  });

  // 移动端点击整行也能打开
  el.tabpanel?.addEventListener('click', e => {
    if (e.target.closest('[data-act]')) return;
    const item = e.target.closest('.link-item');
    if (!item) return;
    const link = getPanelLinks()[Number(item.dataset.idx)];
    if (link) openModal(link);
  });

  // 键盘：Tab 到某一行后回车/空格打开
  el.tabpanel?.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('[data-act]')) return;
    const item = e.target.closest('.link-item');
    if (!item) return;
    e.preventDefault();
    const link = getPanelLinks()[Number(item.dataset.idx)];
    if (link) openModal(link);
  });
}

/* ------------------------------------------------------------------ 微信/QQ 引导 */

async function maybeWeChatGuide() {
  const ua = navigator.userAgent.toLowerCase();
  const isWx = /micromessenger/i.test(ua);
  const isQQ = /qq\//i.test(ua);
  if (!isWx && !isQQ) return;

  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = './assets/css/guide.css';
  document.head.appendChild(link);

  let href = window.location.href;
  try { href = decodeURIComponent(href); } catch {}

  const wrap = document.createElement('div');
  wrap.className = 'browser-guide-page';
  wrap.innerHTML = `
    <div class="guide-text">
      <p class="guide-main">点击右上角 "···" 菜单</p>
      <p class="guide-sub">选择"在浏览器打开"</p>
    </div>
    <div class="guide-icon">
      <div class="browser-icon">
        <svg class="ic" style="width:44px;height:44px"><use href="#i-open"/></svg>
      </div>
      <p class="guide-label">在浏览器打开</p>
    </div>
    <div class="guide-divider">
      <p class="guide-or">或复制链接，到浏览器中打开</p>
    </div>
    <div class="guide-url"><p class="url-text"></p></div>
    <button class="guide-copy-btn" id="guideCopyBtn">立即复制</button>`;
  wrap.querySelector('.url-text').textContent = href;
  document.body.appendChild(wrap);

  const btn = wrap.querySelector('#guideCopyBtn');
  btn?.addEventListener('click', async () => {
    try {
      await copyText(href);
      btn.textContent = '✓ 已复制';
      btn.style.background = '#10b981';
      setTimeout(() => { btn.textContent = '立即复制'; btn.style.background = ''; }, 2000);
    } catch {
      toast('复制失败');
    }
  });
}

/* ------------------------------------------------------------------ 启动 */

function boot() {
  hydrateIcons();
  initOrbit();
  initModal();
  bindEvents();
  updateClearBtn();

  // 刷新后不要恢复旧滚动位置（从结果页回首页时容易停在半页）
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  suggestCtl = initSuggestBox({
    input: el.input,
    box: el.suggest,
    clearBtn: el.clear,
    onPick: () => {
      if (typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
      else el.form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    },
  });

  // 预填最近一次搜索（不自动执行）
  const hist = getHistory();
  if (hist[0] && el.input) {
    el.input.placeholder = hist[0];
  }

  // 支持 ?q=关键词 直接进入结果页（便于分享与调试）
  const q = new URLSearchParams(location.search).get('q');
  if (q) {
    const kw = q.trim();
    if (kw) {
      el.input.value = kw;
      updateClearBtn();
      doSearch(kw, { fromUrl: true });
    }
  }

  maybeWeChatGuide();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}