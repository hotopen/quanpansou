/** 搜索联想：热词 + 历史搜索 + 补全兜底 */

import { recentKeywords } from '../db.mjs';
import { config } from '../config.mjs';

export const HOT_WORDS = [
  '流浪地球2', '三体', '庆余年', '黑神话悟空', '哪吒之魔童闹海',
  '繁花', '狂飙', '沙丘2', '奥本海默', '周处除三害',
  '热辣滚烫', '第二十条', '蜘蛛侠：纵横宇宙', '芭比', '封神第一部',
];

export function suggest(q, limit = config.suggestLimit) {
  const k = String(q || '').trim();
  if (!k) return [];
  const lower = k.toLowerCase();

  const out = [];
  const push = w => {
    if (!w) return;
    if (out.includes(w)) return;
    out.push(w);
  };

  for (const w of HOT_WORDS) {
    if (w.toLowerCase().includes(lower)) push(w);
    if (out.length >= limit) break;
  }

  if (out.length < limit) {
    for (const w of recentKeywords(k, limit)) push(w);
  }

  if (!out.length) {
    push(k);
    push(`${k} 4K`);
    push(`${k} 全集`);
  }

  return out.slice(0, limit).map(word => ({ word }));
}