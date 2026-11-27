/** 通用工具：转义、时间、URL 规范化、元数据解析、评分、剪贴板 */

export function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/** URL 规范化：只保留协议/域名/路径 + pwd 参数 */
export function normalizeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^(magnet|ed2k|thunder):/i.test(s)) return s;
  try {
    const u = new URL(s);
    const pwd = u.searchParams.get('pwd') || u.searchParams.get('password') || '';
    // 保留 hash：移动云盘等站点把资源 ID 放在 hash 路由里，丢了会被误判重复
    let out = `${u.protocol}//${u.host}${u.pathname}${u.hash || ''}`;
    if (pwd) out += `?pwd=${pwd}`;
    return out.replace(/\/+$/, '');
  } catch {
    return s;
  }
}

/** 去重键：忽略提取码参数，把同一分享的带/不带 pwd 视为同一资源 */
export function dedupKey(raw) {
  const u = normalizeUrl(raw);
  if (!u.includes('?')) return u;
  try {
    const url = new URL(u);
    url.searchParams.delete('pwd');
    url.searchParams.delete('password');
    return url.toString().replace(/\/+$/, '');
  } catch {
    return u;
  }
}

export function extractPasscode(raw) {
  const s = String(raw || '');
  try {
    const u = new URL(s);
    return u.searchParams.get('pwd') || u.searchParams.get('password') || '';
  } catch {
    const m = s.match(/[?&](?:pwd|password)=([A-Za-z0-9]{2,12})/);
    return m ? m[1] : '';
  }
}

const SYM_RE = /[\s·：:・.\-_/|【】\[\]()（）~!,，、"'“”‘’]/g;
export function normForMatch(s) {
  return String(s ?? '').toLowerCase().replace(SYM_RE, '');
}

/** 从标题里解析影片元数据 */
export function parseMeta(note) {
  const t = String(note || '');
  const meta = {};

  // 分辨率
  const reso = new Set();
  for (const m of t.matchAll(/(4320[pP]|8K|2160[pP]|4K|1080[pP]|720[pP]|480[pP])/g)) {
    const v = m[1].toUpperCase();
    reso.add(v === '2160P' ? '4K' : v === '4320P' ? '8K' : v);
  }
  if (reso.size) {
    const rank = { '8K': 0, '4K': 1, '1080P': 2, '720P': 3, '480P': 4 };
    meta.resolution = [...reso].sort((a, b) => (rank[a] ?? 9) - (rank[b] ?? 9));
  }

  // 帧率
  if (/(60\s*帧|60\s*fps|\bHFR\b)/i.test(t)) meta.frameRate = '60帧';

  // 画质
  const q = t.match(/(蓝光|BluRay|Blu-ray|HDR10\+|HDR10|HDR|杜比视界|Dolby\s*Vision|Dolby|REMUX|原盘|WEB-?DL)/i);
  if (q) {
    const v = q[1];
    if (/蓝光|BluRay|Blu-ray/i.test(v)) meta.quality = '蓝光';
    else if (/杜比视界|Dolby\s*Vision|Dolby/i.test(v)) meta.quality = '杜比视界';
    else if (/WEB-?DL/i.test(v)) meta.quality = 'WEB-DL';
    else if (/HDR10\+/i.test(v)) meta.quality = 'HDR10+';
    else if (/HDR10/i.test(v)) meta.quality = 'HDR10';
    else if (/HDR/i.test(v)) meta.quality = 'HDR';
    else if (/REMUX|原盘/i.test(v)) meta.quality = 'REMUX';
  }

  // 年份
  const y = t.match(/(19|20)\d{2}/);
  if (y) meta.year = y[0];

  // 集数
  const ep = t.match(/(?:全\s*(\d{1,4})\s*集|(\d{1,4})\s*集全|S(\d{1,2}))/);
  if (ep) {
    if (ep[1]) meta.episodes = `全${ep[1]}集`;
    else if (ep[2]) meta.episodes = `全${ep[2]}集`;
    else if (ep[3]) meta.episodes = `S${String(ep[3]).padStart(2, '0')}`;
  }

  // 编码
  const c = t.match(/(HEVC|H\.?265|x265|H\.?264|x264|AVC)/i);
  if (c) meta.codec = /265|HEVC/i.test(c[1]) ? 'H.265' : 'H.264';

  // 音轨
  const a = t.match(/(DTS-HD|DTS|TrueHD|Atmos|全景声)/i);
  if (a) {
    const v = a[1];
    if (/DTS-HD/i.test(v)) meta.audio = 'DTS-HD';
    else if (/DTS/i.test(v)) meta.audio = 'DTS';
    else if (/TrueHD/i.test(v)) meta.audio = 'TrueHD';
    else meta.audio = 'Atmos';
  }

  // 语言/字幕
  const l = t.match(/(中英字幕|中英双字|国语|粤语|双语|外挂字幕)/);
  if (l) meta.lang = l[1];

  return meta;
}

/** 相关性 + 元数据 + 新鲜度评分 */
export function scoreLink(link, kw, meta = {}) {
  let score = 0;
  const note = String(link.note || '');
  score += 10 * Object.keys(meta).length;

  const rank = { '8K': 16, '4K': 12, '1080P': 6, '720P': 1 };
  if (meta.resolution?.length) score += Math.max(...meta.resolution.map(r => rank[r] || 0));
  if (meta.frameRate) score += 5;
  if (meta.quality && /原盘|REMUX|杜比|Dolby|蓝光|BluRay|HDR/i.test(meta.quality)) score += 5;

  const noteNorm = normForMatch(note);
  const tokens = String(kw || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (tokens.length) {
    let hit = 0;
    for (const tk of tokens) if (noteNorm.includes(normForMatch(tk))) hit++;
    score += 8 * hit;
    if (hit === tokens.length) score += 15;
    const first = normForMatch(tokens[0]);
    if (first && noteNorm.startsWith(first)) score += 40;
    if (noteNorm === first) score -= 20;
  }

  if (link.datetime) {
    const ts = Date.parse(link.datetime);
    if (!Number.isNaN(ts)) {
      const days = (Date.now() - ts) / 864e5;
      const hours = days * 24;
      if (hours <= 4) score += 90;
      else if (hours <= 8) score += 75;
      else if (hours <= 24) score += 55;
      else if (days <= 7) score += Math.round(8 + 24 * (1 - (days - 1) / 6));
      else if (days <= 365) score += Math.round(8 * (1 - days / 365));
    }
  }

  if (link._state === 'ok') score += 8;
  return score;
}

export function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts) || new Date(iso).getFullYear() < 1900) return '';
  const diff = Date.now() - ts;
  if (diff < 0 || diff > 15768e8) return '';
  const mins = Math.floor(diff / 6e4);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  return months < 12 ? `${months} 个月前` : `${Math.floor(months / 12)} 年前`;
}

export function copyText(text) {
  const s = String(text ?? '');
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(s);
  }
  return new Promise((resolve, reject) => {
    try {
      const ta = document.createElement('textarea');
      ta.value = s;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error('copy failed'));
    } catch (e) { reject(e); }
  });
}

const HISTORY_KEY = 'qp_history';
export function getHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { return []; }
}
export function pushHistory(kw) {
  if (!kw) return;
  const list = getHistory().filter(x => x !== kw);
  list.unshift(kw);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 8))); } catch {}
}
export function clearHistory() {
  try { localStorage.removeItem(HISTORY_KEY); } catch {}
}

export function formatBytes(n) {
  if (!n || n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}