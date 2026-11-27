/**
 * 管理后台（P6）
 * 零依赖：手写 SVG 图表 + fetch。
 * 鉴权：账号密码登录（HttpOnly Cookie）。未登录时只显示登录卡片。
 */

const NS = 'http://www.w3.org/2000/svg';
const $ = sel => document.querySelector(sel);

const state = {
  days: 7,
  taskState: '',
  page: 1,
  size: 20,
  stats: null,
  tasks: null,
};

let currentUser = null;

/* ------------------------------ 基础工具 ------------------------------ */

function svg(tag, attrs = {}) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.style.background = isError ? '#b42318' : '#1f2937';
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

/**
 * 顶部常驻横幅：扫码/授权这类「等一下才有结果」的操作，
 * 光靠 toast 容易被忽略，用横幅停久一点。
 */
function banner(msg, kind = 'ok', ms = 6000) {
  let b = $('#admBanner');
  if (!b) {
    b = document.createElement('div');
    b.id = 'admBanner';
    b.className = 'adm-banner';
    b.setAttribute('role', 'status');
    b.setAttribute('aria-live', 'polite');
    document.body.prepend(b);
  }
  b.textContent = msg;
  b.className = `adm-banner ${kind} show`;
  clearTimeout(banner._t);
  banner._t = setTimeout(() => b.classList.remove('show'), ms);
}

/** 页面在后台时闪标题，用户切回来一眼能看到 */
function flashTitle(text) {
  const original = document.title;
  let on = false;
  const timer = setInterval(() => {
    document.title = on ? original : text;
    on = !on;
  }, 700);
  const stop = () => {
    clearInterval(timer);
    document.title = original;
    window.removeEventListener('focus', stop);
  };
  window.addEventListener('focus', stop);
  setTimeout(stop, 10_000);
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (!v) return '0';
  if (v >= 2 ** 40) return `${(v / 2 ** 40).toFixed(2)} TB`;
  if (v >= 2 ** 30) return `${(v / 2 ** 30).toFixed(2)} GB`;
  if (v >= 2 ** 20) return `${(v / 2 ** 20).toFixed(1)} MB`;
  return `${(v / 1024).toFixed(0)} KB`;
}

function fmtPct(r) {
  if (r == null || Number.isNaN(Number(r))) return '—';
  return `${(Number(r) * 100).toFixed(1)}%`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 取一个能被 4 等分、且刻度落在整数上的坐标上限 */
function niceScale(maxVal, ticks = 4) {
  if (!(maxVal > 0)) return { max: ticks, step: 1 };
  const raw = maxVal / ticks;
  const exp = Math.floor(Math.log10(raw));
  const base = 10 ** exp;
  const n = raw / base;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * base;
  return { max: step * ticks, step };
}

/* ------------------------------ 请求 ------------------------------ */

async function req(path, opts = {}) {
  const headers = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  let json = null;
  try { json = await res.json(); } catch {}

  if (res.status === 401) {
    if (json?.data?.must_change_password) {
      showPass('请先修改初始密码');
    } else {
      showLogin('登录已过期，请重新登录');
    }
    const err = new Error(json?.msg || '请先登录');
    err.auth = true;
    throw err;
  }
  if (!res.ok) throw new Error(json?.msg || `HTTP ${res.status}`);
  if (json?.code !== 0) throw new Error(json?.msg || '请求失败');
  return json.data;
}

/* ------------------------------ 登录态 ------------------------------ */

function showLogin(msg) {
  $('#appView').hidden = true;
  $('#passView').hidden = true;
  $('#loginView').hidden = false;
  $('#loginErr').textContent = msg || '';
  if (!msg) setTimeout(() => $('#loginPass')?.focus(), 80);
}

function showPass(msg) {
  $('#appView').hidden = true;
  $('#loginView').hidden = true;
  $('#passView').hidden = false;
  $('#passSub').textContent = msg || '还在使用初始密码，请先设置自己的密码';
  $('#passErr').textContent = '';
  setTimeout(() => $('#passOld')?.focus(), 80);
}

function showApp(user) {
  currentUser = user || null;
  $('#loginView').hidden = true;
  $('#passView').hidden = true;
  $('#appView').hidden = false;
}

async function boot() {
  try {
    const s = await req('/api/admin/session');
    if (s.auth_disabled) {
      showApp('本机');
      await loadAll();
      return;
    }
    if (s.authed && s.must_change_password) {
      showPass();
      return;
    }
    if (s.authed) {
      showApp(s.user);
      await loadAll();
      return;
    }
    showLogin();
  } catch (e) {
    if (e.auth) return;
    showLogin('无法连接服务端');
  }
}

/* ------------------------------ 图表 ------------------------------ */

const CHART_W = 640;
const CHART_H = 230;
const PAD = { l: 52, r: 50, t: 16, b: 30 };

function drawTransferChart(daily) {
  const box = $('#transferChart');
  box.replaceChildren();

  if (!daily.length) {
    box.append(el('div', 'adm-empty-chart', '暂无数据'));
    return;
  }

  const plotW = CHART_W - PAD.l - PAD.r;
  const plotH = CHART_H - PAD.t - PAD.b;
  const n = daily.length;
  const { max: yMax } = niceScale(Math.max(1, ...daily.map(d => d.created)));
  const stepX = plotW / Math.max(n, 1);
  const barW = Math.max(8, Math.min(30, stepX * 0.52));

  const root = svg('svg', { viewBox: `0 0 ${CHART_W} ${CHART_H}`, role: 'img', 'aria-label': '转存量与成功率' });

  // 网格 + 左轴（数量）
  for (let i = 0; i <= 4; i++) {
    const y = PAD.t + plotH - (plotH * i) / 4;
    root.append(svg('line', { x1: PAD.l, y1: y, x2: CHART_W - PAD.r, y2: y, class: 'grid-line' }));
    root.append(Object.assign(svg('text', { x: PAD.l - 8, y: y + 3, class: 'axis-text', 'text-anchor': 'end' }),
      { textContent: String(Math.round((yMax * i) / 4)) }));
  }
  // 右轴（成功率 0-100%）
  for (let i = 0; i <= 4; i++) {
    const y = PAD.t + plotH - (plotH * i) / 4;
    root.append(Object.assign(svg('text', { x: CHART_W - PAD.r + 2, y: y + 3, class: 'axis-text', 'text-anchor': 'start' }),
      { textContent: `${i * 25}%` }));
  }

  const yOf = v => PAD.t + plotH - (Math.min(v, yMax) / yMax) * plotH;
  const xOf = i => PAD.l + stepX * i + stepX / 2;

  // 堆叠柱：成功 / 失败 / 未结算
  daily.forEach((d, i) => {
    const x = xOf(i) - barW / 2;
    const segs = [
      { v: d.succeeded, fill: '#28c566' },
      { v: d.failed, fill: '#e05252' },
      { v: Math.max(0, d.created - d.succeeded - d.failed), fill: '#cdd3e0' },
    ];
    let acc = 0;
    for (const s of segs) {
      if (!s.v) continue;
      const h = (s.v / yMax) * plotH;
      const y = PAD.t + plotH - ((acc + s.v) / yMax) * plotH;
      root.append(svg('rect', { x, y, width: barW, height: Math.max(1, h), class: 'bar', fill: s.fill }));
      acc += s.v;
    }
    // 柱子顶部总数
    if (d.created) {
      root.append(Object.assign(svg('text', { x: xOf(i), y: yOf(d.created) - 5, class: 'axis-text', 'text-anchor': 'middle' }),
        { textContent: String(d.created) }));
    }
  });

  // 成功率折线（跳过 null）
  const pts = daily
    .map((d, i) => ({ i, r: d.success_rate }))
    .filter(p => p.r != null);

  if (pts.length > 1) {
    const path = pts.map((p, k) => `${k ? 'L' : 'M'}${xOf(p.i).toFixed(1)},${(PAD.t + plotH - p.r * plotH).toFixed(1)}`).join(' ');
    root.append(svg('path', { d: path, class: 'series-line', stroke: '#5268ff' }));
    for (const p of pts) {
      root.append(svg('circle', {
        cx: xOf(p.i), cy: PAD.t + plotH - p.r * plotH, r: 3, class: 'dot', fill: '#5268ff',
      }));
    }
  }

  // x 轴标签（密集时隔几个标一个）
  const every = n <= 7 ? 1 : n <= 14 ? 2 : 5;
  daily.forEach((d, i) => {
    if (i % every !== 0 && i !== n - 1) return;
    const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    root.append(Object.assign(
      svg('text', { x: xOf(i), y: CHART_H - 8, class: 'axis-text', 'text-anchor': anchor }),
      { textContent: d.day.slice(5) },
    ));
  });

  box.append(root);

  const legend = el('div', 'adm-chart legend');
  for (const [c, label] of [['#28c566', '成功'], ['#e05252', '失败'], ['#cdd3e0', '未结算'], ['#5268ff', '成功率']]) {
    const item = el('span');
    const dot = el('i');
    dot.style.background = c;
    item.append(dot, document.createTextNode(label));
    legend.append(item);
  }
  box.append(legend);
}

function drawCapacityChart(series) {
  const box = $('#capacityChart');
  box.replaceChildren();

  const s = Array.isArray(series) ? series : [];
  if (s.length < 2) {
    box.append(el('div', 'adm-empty-chart', '采样中…每 30 分钟记录一次，至少需要 2 个点'));
    return;
  }

  const plotW = CHART_W - PAD.l - PAD.r;
  const plotH = CHART_H - PAD.t - PAD.b;
  const values = s.map(p => Number(p.ratio) || 0);
  const lo = Math.max(0, Math.min(...values) - 0.02);
  const hi = Math.min(1, Math.max(...values) + 0.02);
  const span = Math.max(hi - lo, 0.01);

  const root = svg('svg', { viewBox: `0 0 ${CHART_W} ${CHART_H}`, role: 'img', 'aria-label': '容量水位曲线' });

  for (let i = 0; i <= 3; i++) {
    const y = PAD.t + plotH - (plotH * i) / 3;
    root.append(svg('line', { x1: PAD.l, y1: y, x2: CHART_W - PAD.r, y2: y, class: 'grid-line' }));
    root.append(Object.assign(svg('text', { x: PAD.l - 8, y: y + 3, class: 'axis-text', 'text-anchor': 'end' }),
      { textContent: fmtPct(lo + (span * i) / 3) }));
  }

  const xOf = i => PAD.l + (plotW * i) / Math.max(s.length - 1, 1);
  const yOf = v => PAD.t + plotH - ((v - lo) / span) * plotH;

  const line = s.map((p, i) => `${i ? 'L' : 'M'}${xOf(i).toFixed(1)},${yOf(Number(p.ratio) || 0).toFixed(1)}`).join(' ');
  const area = `${line} L${xOf(s.length - 1).toFixed(1)},${PAD.t + plotH} L${xOf(0).toFixed(1)},${PAD.t + plotH} Z`;

  root.append(svg('path', { d: area, class: 'series-area', fill: '#5268ff' }));
  root.append(svg('path', { d: line, class: 'series-line', stroke: '#5268ff' }));

  const last = s[s.length - 1];
  root.append(svg('circle', {
    cx: xOf(s.length - 1), cy: yOf(Number(last.ratio) || 0), r: 4, class: 'dot', fill: '#5268ff',
  }));

  // 起止时间
  root.append(Object.assign(svg('text', { x: PAD.l, y: CHART_H - 8, class: 'axis-text', 'text-anchor': 'start' }),
    { textContent: fmtTime(s[0].at) }));
  root.append(Object.assign(svg('text', { x: CHART_W - PAD.r, y: CHART_H - 8, class: 'axis-text', 'text-anchor': 'end' }),
    { textContent: fmtTime(last.at) }));

  box.append(root);
}

/* ------------------------------ 渲染 ------------------------------ */

function renderKpis(stats) {
  const box = $('#kpis');
  box.replaceChildren();

  const daily = stats.daily || [];
  const today = daily[daily.length - 1] || {};
  const yest = daily[daily.length - 2] || {};
  const diff = (today.created || 0) - (yest.created || 0);

  const cards = [
    {
      k: '今日转存',
      v: today.created || 0,
      unit: '个',
      sub: diff === 0 ? '与昨日持平' : diff > 0
        ? `<span class="up">↑ ${diff}</span> · 对比昨日`
        : `<span class="bad">↓ ${Math.abs(diff)}</span> · 对比昨日`,
    },
    {
      k: '成功率',
      v: fmtPct(stats.totals?.success_rate),
      unit: '',
      sub: `成功 ${stats.totals?.succeeded || 0} / 失败 ${stats.totals?.failed || 0}`,
    },
    {
      k: '有效分享',
      v: stats.shares?.valid || 0,
      unit: '条',
      sub: `累计 ${stats.shares?.total || 0} 条，失效 ${stats.shares?.invalid || 0}`,
    },
    {
      k: '点击',
      v: stats.totals?.clicks || 0,
      unit: '次',
      sub: '推广位 P5 未接入，暂无埋点',
    },
  ];

  for (const c of cards) {
    const card = el('div', 'adm-kpi');
    card.append(el('div', 'adm-kpi-k', c.k));
    const v = el('div', 'adm-kpi-v');
    v.append(document.createTextNode(String(c.v)));
    if (c.unit) v.append(el('small', null, c.unit));
    card.append(v);
    const sub = el('div', 'adm-kpi-sub');
    sub.innerHTML = c.sub;
    card.append(sub);
    box.append(card);
  }
}

function renderCapacityHead(stats) {
  const cap = stats.capacity?.current;
  const bar = $('#capBar');
  const now = $('#capNow');
  if (!cap) {
    bar.className = 'adm-capbar';
    bar.firstElementChild.style.width = '0';
    now.textContent = '账号不可用';
    return;
  }
  const ratio = Number(cap.ratio) || 0;
  bar.className = `adm-capbar ${cap.state === 'stop' || cap.state === 'quota_stop' ? 'stop' : cap.state === 'warn' ? 'warn' : ''}`;
  bar.firstElementChild.style.width = `${Math.min(100, ratio * 100).toFixed(1)}%`;

  const label = { normal: '正常', warn: '接近上限', stop: '已停止转存', quota_stop: '容量未知' }[cap.state] || cap.state;
  now.textContent = `${fmtPct(ratio)} · ${label}（${fmtBytes(cap.used)} / ${fmtBytes(cap.capacity)}）`;
  $('#capHint').textContent = `安全线 ${fmtBytes(cap.quota)}`;
}

function renderFacts(stats) {
  const box = $('#facts');
  box.replaceChildren();

  const a = stats.account;
  const q = stats.queue || {};
  const b = stats.buckets || {};
  const p = stats.pansou || {};

  const rows = [
    ['夸克账号', a ? `${a.nickname || '—'}（${a.vip || '—'}）` : '未授权'],
    ['账号健康', a?.health === 'ok' ? '正常' : (a?.health || '未知')],
    ['VIP 到期', a?.vip_expire_at ? String(a.vip_expire_at).slice(0, 10) : '—'],
    ['容量水位', stats.capacity?.current ? fmtPct(stats.capacity.current.ratio) : '—'],
    ['队列', `${q.pending || 0} 排队 / ${q.running || 0} 执行中`],
    ['队列暂停', q.paused ? `${q.paused}（剩 ${Math.ceil((q.paused_for_ms || 0) / 60000)} 分钟）` : '否'],
    ['桶位', `open ${b.open || 0} / sealed ${b.sealed || 0}${b.overflow ? '（超限）' : ''}`],
    ['回收开关', stats.cleanup_enabled ? '已开启' : '关闭（只 dry-run）'],
    ['Cookie', stats.cookie?.loaded ? (stats.cookie.keys || []).join(', ') : '未加载'],
    ['PanSou', p.ok ? `${p.latency_ms}ms · ${(p.channels || []).join(',') || '默认'}` : (p.error || '不可用')],
    ['资源库', `${stats.resources || 0} 条`],
  ];

  for (const [k, v] of rows) {
    const row = el('div', 'adm-fact');
    row.append(el('span', 'k', k));
    const val = el('span', 'v', v);
    if (k === 'Cookie') val.classList.add('mono');
    row.append(val);
    box.append(row);
  }
}

const STATE_META = {
  succeeded: { label: '成功', cls: 'ok' },
  failed: { label: '失败', cls: 'bad' },
  running: { label: '执行中', cls: 'info' },
  pending: { label: '排队', cls: 'warn' },
  deleted: { label: '已回收', cls: 'idle' },
};

const STAGE_LABEL = { verifying: '验证链接', transferring: '转存', sharing: '生成分享', done: '完成' };

function renderTasks(data) {
  const tbody = $('#taskBody');
  tbody.replaceChildren();

  const list = data.list || [];
  if (!list.length) {
    const tr = el('tr');
    const td = el('td', 'muted', '暂无任务');
    td.colSpan = 9;
    td.style.textAlign = 'center';
    td.style.padding = '28px 0';
    tr.append(td);
    tbody.append(tr);
  }

  for (const t of list) {
    const tr = el('tr');

    const meta = STATE_META[t.state] || { label: t.state, cls: 'idle' };

    tr.append(el('td', 'tid', `#${t.id}`));

    const titleTd = el('td');
    const wrap = el('div');
    wrap.style.cssText = 'display:flex;align-items:center;gap:6px;max-width:320px';
    const span = el('span', 'ttitle', t.resource_title || t.file_name || '—');
    span.title = t.resource_title || '';
    wrap.append(span);
    if (t.resource_status === 'blocked') wrap.append(el('span', 'adm-badge idle', '已屏蔽'));
    titleTd.append(wrap);
    tr.append(titleTd);

    const stTd = el('td');
    const badge = el('span', `adm-badge ${meta.cls}`, meta.label);
    if (t.state === 'failed' && t.error_msg) badge.title = t.error_msg;
    stTd.append(badge);
    tr.append(stTd);

    tr.append(el('td', 'muted', STAGE_LABEL[t.stage] || t.stage || '—'));
    tr.append(el('td', 'muted', String(t.attempts || 0)));
    tr.append(el('td', 'muted', t.size_bytes ? fmtBytes(t.size_bytes) : '—'));

    const shareTd = el('td');
    if (t.share_url && t.share_state === 'valid') {
      const a = el('a', 'tlink', '打开');
      a.href = t.share_url;
      a.target = '_blank';
      a.rel = 'noopener';
      shareTd.append(a);
    } else {
      shareTd.append(el('span', 'muted', t.share_state === 'invalid' ? '已失效' : '—'));
    }
    tr.append(shareTd);

    tr.append(el('td', 'muted', fmtTime(t.created_at)));

    const opTd = el('td');
    const blocked = t.resource_status === 'blocked';
    const btn = el('button', 'adm-btn', blocked ? '恢复' : '屏蔽');
    btn.style.padding = '3px 9px';
    btn.style.fontSize = '12px';
    btn.addEventListener('click', () => blockResource(t.resource_id, btn, !blocked));
    opTd.append(btn);
    tr.append(opTd);

    tbody.append(tr);
  }

  $('#pageInfo').textContent = `第 ${data.page} / ${data.pages} 页 · 共 ${data.total} 条`;
  $('#prevBtn').disabled = data.page <= 1;
  $('#nextBtn').disabled = data.page >= data.pages;
}

function renderPauseButton() {
  const q = state.stats?.queue;
  const btn = $('#pauseBtn');
  const who = currentUser ? `已登录：${currentUser}` : 'P6';
  if (q?.paused) {
    btn.textContent = '恢复转存';
    btn.classList.add('adm-btn--primary');
    $('#subtitle').textContent = `已暂停：${q.paused}`;
  } else {
    btn.textContent = '暂停转存';
    btn.classList.remove('adm-btn--primary');
    $('#subtitle').textContent = who;
  }
}

/* ------------------------------ 业务动作 ------------------------------ */

async function blockResource(id, btn, blocked = true) {
  if (!id) return;
  const tip = blocked
    ? `屏蔽资源 #${id}？\n屏蔽后用户点「获取」会直接拿原链接，不再占用转存额度。`
    : `恢复资源 #${id}？\n恢复后会重新排队转存。`;
  if (!window.confirm(tip)) return;
  btn.disabled = true;
  try {
    await req(`/api/admin/resources/${id}/block`, { body: { blocked } });
    toast(blocked ? `资源 #${id} 已屏蔽` : `资源 #${id} 已恢复`);
    await Promise.all([loadTasks(), loadStats()]);
  } catch (e) {
    toast(e.message, true);
    btn.disabled = false;
  }
}

async function togglePause() {
  const paused = Boolean(state.stats?.queue?.paused);
  const btn = $('#pauseBtn');
  btn.disabled = true;
  try {
    const data = await req('/api/admin/pause', {
      body: paused ? { paused: false } : { paused: true, minutes: 60, reason: 'manual' },
    });
    toast(paused ? '转存已恢复' : '转存已暂停 60 分钟');
    await loadAll();
    void data;
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function syncAccount() {
  const btn = $('#syncBtn');
  btn.disabled = true;
  btn.textContent = '探测中…';
  try {
    const d = await req('/api/admin/account/sync', { body: {} });
    toast(d.ok ? `账号正常：${d.nickname}（${d.vip}）` : '账号异常，详见服务端日志', !d.ok);
    await loadStats();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '重探账号';
  }
}

async function cleanupDryRun() {
  const btn = $('#cleanupBtn');
  const out = $('#cleanupOut');
  btn.disabled = true;
  out.replaceChildren();
  try {
    const d = await req('/api/admin/cleanup/run', { body: { dry: true } });
    const list = d.list || [];
    if (!list.length) {
      out.append(el('div', 'adm-fact', '没有 sealed 桶'));
    }
    for (const it of list) {
      const row = el('div', 'adm-fact');
      row.append(el('span', 'k mono', it.path || '—'));
      row.append(el('span', 'v', it.error
        ? `失败：${it.error}`
        : `${it.files || 0} 文件 · ${fmtBytes(it.bytes)} · 将删 ${it.wouldDelete ?? 0} 项`));
      out.append(row);
    }
    toast('dry-run 完成，未删除任何文件');
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------ 加载 ------------------------------ */

async function loadStats() {
  const stats = await req(`/api/admin/stats?days=${state.days}`);
  state.stats = stats;

  renderKpis(stats);
  renderCapacityHead(stats);
  renderFacts(stats);
  renderPauseButton();
  drawTransferChart(stats.daily || []);
  drawCapacityChart(stats.capacity?.series || []);

  $('#rangeHint').textContent = stats.range?.from ? `${stats.range.from} → ${stats.range.to}` : '';
}

async function loadTasks() {
  const qs = new URLSearchParams({
    page: String(state.page),
    size: String(state.size),
  });
  if (state.taskState) qs.set('state', state.taskState);
  const data = await req(`/api/admin/transfers?${qs}`);
  state.tasks = data;
  renderTasks(data);
}

async function loadAll() {
  $('#refreshBtn').disabled = true;
  try {
    await Promise.all([loadStats(), loadTasks(), loadQuark(), loadPansou(), loadCloudTypes()]);
  } catch (e) {
    if (!e.auth) toast(e.message, true);
  } finally {
    $('#refreshBtn').disabled = false;
  }
}

/* ------------------------------ 搜索源 PanSou ------------------------------ */

const PS_SRC = { admin: '后台', env: '默认' };

function psRow(k, v, cls) {
  const row = el('div', 'adm-fact');
  row.append(el('span', 'k', k));
  const val = el('span', 'v', v == null ? '—' : String(v));
  if (cls) val.classList.add(cls);
  row.append(val);
  return row;
}

async function loadPansou() {
  const d = await req('/api/admin/pansou/status');
  renderPansou(d);
}

const PS_STATUS_LABEL = {
  ok: '全部可用',
  partial: '部分可用',
  error: '全部不可用',
  no_source: '没有启用的源',
};

function renderPansou(d) {
  const cfg = d.config || {};
  const h = d.health || {};
  const alive = Number(h.alive) || 0;
  const enabledCount = Number(h.total) || 0;
  const allSources = cfg.sources || [];
  const offCount = allSources.filter(s => s.enabled === false).length;

  $('#pansouHint').textContent = enabledCount
    ? `${alive}/${enabledCount} 个启用源可用${offCount ? `（${offCount} 个停用）` : ''}`
    : '没有启用的源，搜索会失败';

  const box = $('#pansouStatus');
  box.replaceChildren();
  box.append(psRow('启用源可用',
    enabledCount ? `${alive} / ${enabledCount}${offCount ? `（另 ${offCount} 个停用）` : ''}` : '0 个（全部停用）',
    h.ok ? 'ok' : 'bad'));
  box.append(psRow('最快延迟', h.latency_ms ? `${h.latency_ms}ms` : '—'));
  box.append(psRow('探活结论', PS_STATUS_LABEL[h.status] || h.status || h.error || '—'));
  box.append(psRow('服务端可用频道', (h.channels || []).join(', ') || '—', 'mono'));
  box.append(psRow('服务端可用插件', (h.plugins || []).join(', ') || '—', 'mono'));
  box.append(psRow('请求携带频道', (cfg.channels || []).join(', ') || '不传（用 PanSou 默认）'));

  if (!enabledCount) {
    box.append(psRow('注意', '所有源都停用了，前台搜索会直接返回「搜索服务暂时不可用」', 'bad'));
  }

  $('#psSourcesSrc').textContent = PS_SRC[cfg.origin?.sources] || '';
  renderSources(cfg.sources || [], h.sources || []);

  // 表单回填 + 标出来源，让管理员知道这个值是后台设的还是 env 带来的
  $('#psChannels').value = (cfg.channels || []).join(',');
  $('#psPlugins').value = (cfg.plugins || []).join(',');
  $('#psTimeout').value = cfg.timeout_ms ?? '';
  $('#psRetries').value = cfg.retries ?? '';
  for (const [id, key] of [['#psChannelsSrc', 'channels'], ['#psPluginsSrc', 'plugins'], ['#psTimeoutSrc', 'timeout_ms'], ['#psRetriesSrc', 'retries']]) {
    const tag = $(id);
    if (tag) tag.textContent = PS_SRC[cfg.origin?.[key]] || '';
  }

  renderPansouCache(d.cache || {});
}

/* ---------- 源列表 ---------- */

/**
 * 一行源：名称 / 地址 / 状态 / 操作。
 * 启停状态放在 tr.dataset.enabled 上，不用 checkbox —— main.css 全局
 * `input { appearance: none; border: none; background: transparent }` 会把
 * 原生复选框剥成一片空白，用户根本看不到勾没勾。
 */
function buildSourceRow(s = {}, h = null) {
  const tr = document.createElement('tr');
  tr.dataset.id = s.id || '';
  tr.dataset.enabled = s.enabled === false ? '0' : '1';

  const tdName = el('td');
  const name = el('input', 'adm-src-input');
  name.value = s.name || '';
  name.placeholder = '名称';
  name.dataset.field = 'name';
  tdName.append(name);

  const tdBase = el('td');
  const base = el('input', 'adm-src-input');
  base.value = s.base || '';
  base.placeholder = 'http://127.0.0.1:8888';
  base.spellcheck = false;
  base.dataset.field = 'base';
  tdBase.append(base);

  const off = s.enabled === false;
  const tdSt = el('td');
  if (off) tdSt.append(el('span', 'adm-badge idle', '已停用'));
  else if (!h) tdSt.append(el('span', 'adm-badge warn', '未探活'));
  else if (h.ok) tdSt.append(el('span', 'adm-badge ok', `正常 ${h.latency_ms}ms`));
  else {
    const b = el('span', 'adm-badge bad', '连接失败');
    b.title = h.error || '';
    tdSt.append(b);
  }

  const tdOp = el('td');
  const toggle = el('button', 'adm-btn', off ? '启用' : '停用');
  toggle.type = 'button';
  toggle.dataset.act = 'toggle';
  toggle.style.padding = '3px 10px';
  toggle.style.marginRight = '6px';

  const del = el('button', 'adm-btn adm-btn--danger', '删除');
  del.type = 'button';
  del.dataset.act = 'del';
  del.style.padding = '3px 10px';

  tdOp.append(toggle, del);

  tr.append(tdName, tdBase, tdSt, tdOp);
  return tr;
}

function renderSources(sources, healthSources) {
  const tbody = $('#psSourceBody');
  tbody.replaceChildren();

  const byId = new Map((healthSources || []).map(s => [s.id, s]));
  for (const s of sources) tbody.append(buildSourceRow(s, byId.get(s.id)));

  if (!sources.length) {
    const tr = el('tr');
    const td = el('td', 'muted', '还没有搜索源，点「添加一行」');
    td.colSpan = 4;
    td.style.textAlign = 'center';
    td.style.padding = '18px 0';
    tr.append(td);
    tbody.append(tr);
  }
}

function collectSources() {
  return [...document.querySelectorAll('#psSourceBody tr[data-id]')].map(tr => ({
    id: tr.dataset.id || '',
    name: tr.querySelector('input[data-field="name"]')?.value || '',
    base: tr.querySelector('input[data-field="base"]')?.value || '',
    enabled: tr.dataset.enabled !== '0',
  }));
}

/** 统一提交源列表；成功/失败都重载一次，避免界面上留着未落库的状态 */
async function commitSources(okMsg) {
  try {
    await req('/api/admin/pansou/sources', { body: { sources: collectSources() } });
    if (okMsg) toast(okMsg);
    await loadPansou();
    return true;
  } catch (e) {
    toast(e.message, true);
    await loadPansou().catch(() => {});
    return false;
  }
}

/** 停用 / 启用：立即提交整表（连同当前未保存的名称/地址编辑） */
async function toggleSource(tr, btn) {
  const wasOff = tr.dataset.enabled === '0';
  tr.dataset.enabled = wasOff ? '1' : '0';
  btn.disabled = true;
  await commitSources(wasOff ? '已启用，下次搜索会查询它' : '已停用，下次搜索不再查询它');
}

function addSourceRow() {
  const tbody = $('#psSourceBody');
  const empty = tbody.querySelector('td[colspan]');
  if (empty) tbody.replaceChildren();

  const tr = buildSourceRow({ id: '', name: '', base: '', enabled: true }, null);
  tbody.append(tr);
  tr.querySelector('input[data-field="base"]')?.focus();
}

/* ---------- 开放网盘类型 ---------- */

let psTypes = [];

function renderCloudTypes(d) {
  psTypes = d.enabled || [];
  const on = new Set(psTypes);
  const box = $('#psTypes');
  box.replaceChildren();

  for (const o of d.options || []) {
    const b = el('button', 'adm-chip', o.short || o.name);
    b.type = 'button';
    b.dataset.id = o.id;
    b.title = o.name;
    b.setAttribute('aria-pressed', String(on.has(o.id)));
    box.append(b);
  }
}

async function loadCloudTypes() {
  renderCloudTypes(await req('/api/admin/cloud-types'));
}

async function toggleCloudType(btn) {
  const id = btn.dataset.id;
  if (!id) return;

  const on = new Set(psTypes);
  if (on.has(id)) {
    if (on.size <= 1) {
      toast('至少保留一个类型，否则搜索永远是空的', true);
      return;
    }
    on.delete(id);
  } else {
    on.add(id);
  }

  btn.disabled = true;
  try {
    const d = await req('/api/admin/cloud-types', { body: { types: [...on] } });
    renderCloudTypes(d);
    toast(`已${on.has(id) ? '开放' : '关闭'}「${btn.title || id}」`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function resetCloudTypes() {
  const btn = $('#psTypesResetBtn');
  btn.disabled = true;
  try {
    renderCloudTypes(await req('/api/admin/cloud-types', { body: { reset: true } }));
    toast('已恢复：只开放夸克');
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function savePansouSources() {
  const btn = $('#psSourcesSaveBtn');
  btn.disabled = true;
  try {
    await commitSources('源列表已保存，下次搜索立即生效');
  } finally {
    btn.disabled = false;
  }
}

async function resetPansouSources() {
  if (!confirm('恢复为环境变量里的单一地址？后台添加的源会全部丢掉。')) return;
  const btn = $('#psSourcesResetBtn');
  btn.disabled = true;
  try {
    await req('/api/admin/pansou/sources', { body: { reset: true } });
    toast('源列表已恢复默认');
    await loadPansou();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

function renderPansouCache(c) {
  const box = $('#psCache');
  box.replaceChildren();

  const total = Number(c.total) || 0;
  const live = Number(c.live) || 0;
  const expired = Number(c.expired) || 0;

  box.append(psRow('关键词', `${total} 条（未过期 ${live} / 已过期 ${expired}）`));
  box.append(psRow('缓存有效期', `${c.ttl_min ?? 30} 分钟（空结果 5 分钟）`));

  const recent = Array.isArray(c.recent) ? c.recent : [];
  if (recent.length) {
    const wrap = el('div', 'adm-fact');
    wrap.append(el('span', 'k', '最近关键词'));
    const v = el('span', 'v');
    v.textContent = recent.slice(0, 6).map(r => `${r.kw_norm}(${r.total})`).join(' · ');
    wrap.append(v);
    box.append(wrap);
  }
}

async function savePansouConfig() {
  const btn = $('#psSaveBtn');
  btn.disabled = true;
  try {
    await req('/api/admin/pansou/config', {
      body: {
        channels: $('#psChannels').value,
        plugins: $('#psPlugins').value,
        timeout_ms: $('#psTimeout').value,
        retries: $('#psRetries').value,
      },
    });
    toast('参数已保存，下次搜索立即生效');
    await loadPansou();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function resetPansouConfig() {
  if (!confirm('恢复到环境变量/默认参数？后台设置的频道、插件、超时、重试都会被清掉。')) return;
  const btn = $('#psResetBtn');
  btn.disabled = true;
  try {
    await req('/api/admin/pansou/config', { body: { reset: true } });
    toast('已恢复默认参数');
    await loadPansou();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

function renderPansouTest(d) {
  const box = $('#psTestOut');
  box.replaceChildren();

  const dropped = d.dropped || {};
  const upstream = Number(d.upstream_total) || 0;
  const keep = Number(d.total) || 0;
  const byType = d.by_type || {};
  const upByType = d.upstream_by_type || {};

  box.append(psRow('关键词', d.kw));
  box.append(psRow('上游条数', `${upstream} 条（${d.upstream_ms}ms）`));

  const srcs = Array.isArray(d.sources) ? d.sources : [];
  if (srcs.length) {
    const detail = srcs
      .map(s => (s.ok ? `${s.name} ${s.total}条/${s.latency_ms}ms` : `${s.name} 失败`))
      .join(' · ');
    box.append(psRow('各源返回', detail, srcs.every(s => s.ok) ? 'ok' : 'bad'));
  }

  box.append(psRow('清洗后', `${keep} 条（过滤广告 ${dropped.ad || 0}、重复 ${dropped.duplicate || 0}）`,
    keep > 0 ? 'ok' : 'bad'));
  box.append(psRow('总耗时', `${d.elapsed_ms}ms`));

  const types = Object.keys(byType);
  if (types.length) {
    const detail = types
      .sort((a, b) => byType[b] - byType[a])
      .map(t => `${t} ${byType[t]}/${upByType[t] ?? byType[t]}`)
      .join(' · ');
    box.append(psRow('按网盘（保留/上游）', detail));
  }

  if (!keep) {
    box.append(psRow('结论', '这个词在 PanSou 里没有可用结果，考虑加频道或插件', 'bad'));
  }

  const samples = Array.isArray(d.samples) ? d.samples : [];
  if (samples.length) {
    const wrap = el('div', 'adm-fact');
    wrap.style.alignItems = 'flex-start';
    wrap.append(el('span', 'k', '样本'));
    const v = el('div', 'v');
    v.style.textAlign = 'left';
    v.style.flex = '1';
    v.style.minWidth = '0';
    for (const s of samples.slice(0, 6)) {
      const line = el('div', 'adm-sample');
      line.textContent = `[${s.disk_type}] ${s.title}`;
      v.append(line);
    }
    wrap.append(v);
    box.append(wrap);
  }
}

async function testPansou() {
  const kw = $('#psTestKw').value.trim();
  if (!kw) {
    toast('先输入关键词', true);
    return;
  }
  const btn = $('#psTestBtn');
  btn.disabled = true;
  $('#psTestOut').replaceChildren(el('div', 'adm-fact', '正在向 PanSou 回源…'));
  try {
    const d = await req('/api/admin/pansou/test', { body: { kw } });
    renderPansouTest(d);
  } catch (e) {
    $('#psTestOut').replaceChildren(psRow('失败', e.message, 'bad'));
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function clearSearchCache(mode) {
  if (mode === 'all' && !confirm('清空全部搜索缓存？之后每个关键词都会重新回源，PanSou 压力会短暂变大。')) return;
  const btn = mode === 'all' ? $('#psClearAllBtn') : $('#psClearExpiredBtn');
  btn.disabled = true;
  try {
    const d = await req('/api/admin/pansou/cache/clear', { body: { mode } });
    renderPansouCache(d.cache || {});
    toast(d.removed ? `已清理 ${d.removed} 条缓存` : '没有需要清理的缓存');
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------ 夸克账号接入 ------------------------------ */

let qrTimer = null;

function fmtRemain(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function renderQuark(d) {
  const skill = d.skill || {};
  const web = d.web || {};

  const cells = [
    {
      lbl: '通道 A · 官方 Skill',
      val: skill.bound ? `已授权 · ${skill.nickname || '—'}` : '未授权',
      cls: skill.bound ? 'ok' : 'bad',
    },
    { lbl: '账号类型', val: skill.vip || '—', cls: skill.vip ? '' : 'muted' },
    {
      lbl: '通道 B · 网页 Cookie',
      val: web.loaded ? `已加载 · ${(web.keys || []).length} 项` : '未加载',
      cls: web.loaded ? 'ok' : 'bad',
    },
    {
      lbl: '回收模块',
      val: d.cleanup_enabled ? '已开启' : '关闭（仅 dry-run）',
      cls: d.cleanup_enabled ? 'ok' : 'muted',
    },
  ];

  const box = $('#quarkStatus');
  box.replaceChildren();
  for (const c of cells) {
    const it = el('div', 'item');
    it.append(el('span', 'lbl', c.lbl));
    it.append(el('span', `val ${c.cls || ''}`, c.val));
    box.append(it);
  }

  // 授权码获取指引（来自后端 AUTH_GUIDE，保证文案只有一份）
  const guide = skill.auth_guide;
  if (guide) {
    const steps = $('#authSteps');
    if (steps && Array.isArray(guide.steps) && guide.steps.length) {
      steps.replaceChildren();
      for (const s of guide.steps) steps.append(el('li', '', s));
    }
    const note = $('#authGuideNote');
    if (note && guide.note) {
      note.replaceChildren();
      note.append(el('strong', '', `授权码 ${guide.ttl_min} 分钟内有效`));
      note.append(document.createTextNode(`，${guide.note}`));
    }
  }

  // 扫码可用性
  if (!web.qr_available) {
    $('#qrStartBtn').disabled = true;
    $('#qrOut').replaceChildren(el('div', 'adm-fact', '本机未找到 Chromium / Chrome，扫码不可用'));
  } else {
    $('#qrStartBtn').disabled = false;
  }
}

async function loadQuark() {
  const d = await req('/api/admin/quark/status');
  renderQuark(d);
}

function setQrState(state, extra) {
  const img = $('#qrImg');
  const ph = $('#qrPlaceholder');
  const startBtn = $('#qrStartBtn');
  const cancelBtn = $('#qrCancelBtn');
  const out = $('#qrOut');

  if (state === 'waiting') {
    img.hidden = false;
    ph.hidden = true;
    startBtn.disabled = true;
    cancelBtn.hidden = false;
    out.replaceChildren(el('div', 'adm-fact', extra || '等待扫码…'));
  } else if (state === 'success') {
    img.hidden = true;
    ph.hidden = false;
    ph.textContent = '登录成功，Cookie 已写入';
    startBtn.disabled = false;
    cancelBtn.hidden = true;
    out.replaceChildren(el('div', 'adm-fact', '✓ 已获取 Cookie，回收模块可用'));
  } else if (state === 'idle') {
    img.hidden = true;
    ph.hidden = false;
    ph.textContent = '点下方按钮生成二维码';
    startBtn.disabled = false;
    cancelBtn.hidden = true;
    out.replaceChildren();
  }
}

function stopQrPoll() {
  if (qrTimer) {
    clearInterval(qrTimer);
    qrTimer = null;
  }
}

async function startQr() {
  const btn = $('#qrStartBtn');
  btn.disabled = true;
  try {
    const r = await req('/api/admin/quark/qr/start', { body: {} });
    if (!r.ok) {
      toast(r.error || '生成二维码失败', true);
      btn.disabled = false;
      return;
    }

    if (r.mode === 'confirm') {
      // 本机客户端已登录，夸克给的是「确认登录」，不需要扫码
      setQrState('waiting', '已自动点击「确认登录」，正在等待结果…');
      banner('检测到本机夸克客户端已登录，已自动确认，正在获取 Cookie', 'ok', 6000);
    } else {
      $('#qrImg').src = r.qr;
      setQrState('waiting', '请用夸克 App 扫码（5 分钟内有效）');
    }

    stopQrPoll();
    qrTimer = setInterval(async () => {
      try {
        const p = await req('/api/admin/quark/qr/poll');
        if (p.ok) {
          stopQrPoll();
          setQrState('success');
          banner(`登录成功，Cookie 已写入（${(p.keys || []).length} 项）`, 'ok', 8000);
          toast('登录成功');
          flashTitle('✓ 登录成功');
          await loadQuark();
          return;
        }
        if (p.state === 'expired' || p.state === 'error') {
          stopQrPoll();
          setQrState('idle');
          banner(p.error || '二维码已过期，请重新发起', 'bad', 8000);
          toast(p.error || '二维码已过期', true);
          return;
        }
        if (p.qr) $('#qrImg').src = p.qr;
      } catch (e) {
        stopQrPoll();
        setQrState('idle');
        if (!e.auth) {
          banner(e.message || '轮询失败', 'bad', 8000);
          toast(e.message, true);
        }
      }
    }, 1500);
  } catch (e) {
    toast(e.message, true);
    btn.disabled = false;
  }
}

async function cancelQr() {
  stopQrPoll();
  try { await req('/api/admin/quark/qr/cancel', { body: {} }); } catch {}
  setQrState('idle');
}

async function submitToken() {
  const btn = $('#authSubmitBtn');
  const out = $('#authOut');
  const token = $('#authToken').value.trim();
  if (!token) {
    toast('请先粘贴授权码', true);
    return;
  }
  btn.disabled = true;
  out.replaceChildren();
  try {
    const r = await req('/api/admin/quark/login-token', { body: { token } });
    $('#authToken').value = '';
    const rows = [
      ['结果', r.msg || '授权成功'],
      ['昵称', r.account?.nickname || r.nickname || '—'],
      ['会员', r.account?.vip || r.vip || '—'],
    ];
    if (r.vipUrl) rows.push(['会员权益', r.vipUrl]);
    for (const [k, v] of rows) {
      const row = el('div', 'adm-fact');
      row.append(el('span', 'k', k));
      row.append(el('span', 'v', String(v)));
      out.append(row);
    }
    toast('授权成功');
    banner(`授权成功：${r.account?.nickname || r.nickname || '账号'}（${r.account?.vip || r.vip || '—'}）`, 'ok', 8000);
    flashTitle('✓ 授权成功');
    await loadQuark();
  } catch (e) {
    toast(e.message, true);
    banner(e.message || '授权失败', 'bad', 8000);
    out.append(el('div', 'adm-fact', e.message));
  } finally {
    btn.disabled = false;
  }
}

async function revokeAuth() {
  if (!confirm('解除授权后，转存功能会立即失效，需要重新授权。继续？')) return;
  const out = $('#authOut');
  out.replaceChildren();
  try {
    const r = await req('/api/admin/quark/revoke', { body: {} });
    const row = el('div', 'adm-fact');
    row.append(el('span', 'k', '解绑地址'));
    row.append(el('span', 'v', r.revokeUrl || r.msg || '—'));
    out.append(row);
    out.append(el('div', 'adm-fact', '需在「夸克网盘独立端 App」中打开该地址完成解绑，不要在普通浏览器打开。'));
    await loadQuark();
  } catch (e) {
    toast(e.message, true);
  }
}

async function submitCookie() {
  const btn = $('#cookieSubmitBtn');
  const out = $('#cookieOut');
  const cookie = $('#cookieInput').value.trim();
  if (!cookie) {
    toast('请先粘贴 Cookie', true);
    return;
  }
  btn.disabled = true;
  out.replaceChildren();
  try {
    const r = await req('/api/admin/quark/cookie', { body: { cookie } });
    $('#cookieInput').value = '';
    const row = el('div', 'adm-fact');
    row.append(el('span', 'k', '已加载'));
    row.append(el('span', 'v', `${(r.keys || []).length} 项：${(r.keys || []).join(', ')}`));
    out.append(row);
    toast('Cookie 已保存');
    banner(`Cookie 已写入（${(r.keys || []).length} 项），回收模块可用`, 'ok', 8000);
    flashTitle('✓ Cookie 已保存');
    await loadQuark();
  } catch (e) {
    toast(e.message, true);
    banner(e.message || 'Cookie 保存失败', 'bad', 8000);
    out.append(el('div', 'adm-fact', e.message));
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------ 事件 ------------------------------ */

$('#rangeSeg').addEventListener('click', e => {
  const b = e.target.closest('button[data-days]');
  if (!b) return;
  state.days = Number(b.dataset.days);
  for (const x of $('#rangeSeg').querySelectorAll('button')) {
    x.setAttribute('aria-pressed', String(x === b));
  }
  loadStats().catch(err => toast(err.message, true));
});

$('#stateSeg').addEventListener('click', e => {
  const b = e.target.closest('button[data-state]');
  if (!b) return;
  state.taskState = b.dataset.state;
  state.page = 1;
  for (const x of $('#stateSeg').querySelectorAll('button')) {
    x.setAttribute('aria-pressed', String(x === b));
  }
  loadTasks().catch(err => toast(err.message, true));
});

$('#prevBtn').addEventListener('click', () => {
  if (state.page <= 1) return;
  state.page -= 1;
  loadTasks().catch(err => toast(err.message, true));
});

$('#nextBtn').addEventListener('click', () => {
  if (state.tasks && state.page >= state.tasks.pages) return;
  state.page += 1;
  loadTasks().catch(err => toast(err.message, true));
});

$('#refreshBtn').addEventListener('click', loadAll);
$('#pauseBtn').addEventListener('click', togglePause);
$('#syncBtn').addEventListener('click', syncAccount);
$('#cleanupBtn').addEventListener('click', cleanupDryRun);

// 搜索源 PanSou
$('#pansouProbeBtn').addEventListener('click', async () => {
  const btn = $('#pansouProbeBtn');
  btn.disabled = true;
  try {
    await loadPansou();
    toast('已重新探活');
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});
$('#psSaveBtn').addEventListener('click', savePansouConfig);
$('#psResetBtn').addEventListener('click', resetPansouConfig);
$('#psSourcesSaveBtn').addEventListener('click', savePansouSources);
$('#psSourcesAddBtn').addEventListener('click', addSourceRow);
$('#psSourcesResetBtn').addEventListener('click', resetPansouSources);
$('#psSourceBody').addEventListener('click', e => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const tr = btn.closest('tr');
  if (!tr) return;

  if (btn.dataset.act === 'toggle') {
    toggleSource(tr, btn);
    return;
  }

  if (btn.dataset.act === 'del') {
    if ($('#psSourceBody').querySelectorAll('tr[data-id]').length <= 1) {
      toast('至少要保留一个源；想临时关掉请用「停用」', true);
      return;
    }
    tr.remove();
    commitSources('源已删除');
  }
});
$('#psTestBtn').addEventListener('click', testPansou);
$('#psTestKw').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    testPansou();
  }
});
$('#psClearExpiredBtn').addEventListener('click', () => clearSearchCache('expired'));
$('#psClearAllBtn').addEventListener('click', () => clearSearchCache('all'));
$('#psTypes').addEventListener('click', e => {
  const chip = e.target.closest('button[data-id]');
  if (chip) toggleCloudType(chip);
});
$('#psTypesResetBtn').addEventListener('click', resetCloudTypes);

// 夸克接入：Tab 切换
$('#quarkSeg').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  const tab = b.dataset.tab;
  for (const x of $('#quarkSeg').querySelectorAll('button')) {
    x.setAttribute('aria-pressed', String(x === b));
  }
  $('#paneSkill').hidden = tab !== 'skill';
  $('#paneWeb').hidden = tab !== 'web';
});

$('#qrStartBtn').addEventListener('click', startQr);
$('#qrCancelBtn').addEventListener('click', cancelQr);
$('#authSubmitBtn').addEventListener('click', submitToken);
$('#authRevokeBtn').addEventListener('click', revokeAuth);
$('#cookieSubmitBtn').addEventListener('click', submitCookie);

// 离开页面时停掉轮询，避免后台空转
window.addEventListener('beforeunload', () => {
  stopQrPoll();
});

$('#logoutBtn').addEventListener('click', async () => {
  try { await req('/api/admin/logout', { body: {} }); } catch {}
  showLogin();
});

$('#loginForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = $('#loginBtn');
  const err = $('#loginErr');
  btn.disabled = true;
  err.textContent = '';
  try {
    const d = await req('/api/admin/login', {
      body: { user: $('#loginUser').value.trim(), pass: $('#loginPass').value },
    });
    $('#loginPass').value = '';
    if (d.must_change_password) {
      showPass();
      return;
    }
    showApp(d.user);
    await loadAll();
  } catch (e) {
    err.textContent = e.message || '登录失败';
  } finally {
    btn.disabled = false;
  }
});

$('#passForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = $('#passBtn');
  const err = $('#passErr');
  const old = $('#passOld').value;
  const next = $('#passNext').value;
  const next2 = $('#passNext2').value;

  err.textContent = '';
  if (next !== next2) { err.textContent = '两次输入的新密码不一致'; return; }
  if (next.length < 8) { err.textContent = '密码至少 8 位'; return; }

  btn.disabled = true;
  try {
    const d = await req('/api/admin/password', { body: { old, next } });
    $('#passOld').value = '';
    $('#passNext').value = '';
    $('#passNext2').value = '';
    toast('密码已更新');
    showApp(d.user);
    await loadAll();
  } catch (e) {
    err.textContent = e.message || '修改失败';
  } finally {
    btn.disabled = false;
  }
});

$('#changePassBtn').addEventListener('click', () => {
  showPass('修改后其它设备上的会话会失效');
});

boot();

// 队列状态会变，30 秒自动刷新一次（页面可见且已登录时）
setInterval(() => {
  if (document.hidden) return;
  if ($('#appView').hidden) return;
  loadStats().catch(() => {});
}, 30_000);