/**
 * 网盘类型定义与图标
 * P1 用「品牌色圆角 + 字母」生成 SVG data URI，风格统一、零外链。
 * P5 可替换为 simple-icons 官方图形，接口不变。
 */

export const CLOUD_TYPES = [
  { id: 'quark',   name: '夸克网盘', short: '夸克', color: '#3a25dc', letter: 'Q' },
  { id: 'xunlei',  name: '迅雷网盘', short: '迅雷', color: '#1190f2', letter: 'X' },
  { id: 'baidu',   name: '百度网盘', short: '百度', color: '#05a7ff', letter: 'B' },
  { id: 'uc',      name: 'UC网盘',   short: 'UC',   color: '#ec813f', letter: 'U' },
  { id: 'mobile',  name: '移动云盘', short: '移动', color: '#0090fe', letter: 'M' },
  { id: 'guangya', name: '光鸭云盘', short: '光鸭', color: '#ff6800', letter: 'G' },
  { id: 'aliyun',  name: '阿里云盘', short: '阿里', color: '#7180f3', letter: 'A' },
  { id: 'tianyi',  name: '天翼云盘', short: '天翼', color: '#f1771a', letter: 'T' },
  { id: '115',     name: '115网盘',  short: '115',  color: '#234887', letter: '1' },
  { id: 'pikpak',  name: 'PikPak',   short: 'PikPak', color: '#0ea5e9', letter: 'P' },
  { id: '123',     name: '123网盘',  short: '123',  color: '#597dfc', letter: '#' },
  { id: 'magnet',  name: '磁力链接', short: '磁力', color: '#da4453', letter: 'M' },
  { id: 'ed2k',    name: '电驴链接', short: '电驴', color: '#ae5130', letter: 'E' },
];

export const CLOUD_BY_ID = Object.fromEntries(CLOUD_TYPES.map(t => [t.id, t]));

/** Tab 展示顺序（对齐原站） */
export const TAB_ORDER = [
  'quark', 'xunlei', 'baidu', 'uc', 'mobile', 'guangya',
  'aliyun', 'tianyi', '115', 'pikpak', '123', 'magnet', 'ed2k',
];

function svgFor(t) {
  const letter = String(t.letter || t.short.slice(0, 1)).replace(/[<>&"]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">`
    + `<rect width="48" height="48" rx="13" fill="${t.color}"/>`
    + `<text x="24" y="32" text-anchor="middle" font-family="Arial,Helvetica,sans-serif"`
    + ` font-size="22" font-weight="700" fill="#ffffff">${letter}</text>`
    + `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const cache = new Map();

export function iconUrl(id) {
  if (cache.has(id)) return cache.get(id);
  const t = CLOUD_BY_ID[id] || { color: '#9ca3af', letter: '?' };
  const url = svgFor(t);
  cache.set(id, url);
  return url;
}

export function cloudName(id) {
  return (CLOUD_BY_ID[id] || { name: '其他网盘' }).name;
}

export function cloudShort(id) {
  return (CLOUD_BY_ID[id] || { short: '其他' }).short;
}