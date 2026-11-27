import { search, acquire } from './public/js/api.js';

const cases = [
  { kw: '流浪地球2' },
  { kw: '三体' },
  { kw: 'empty' },
];

for (const c of cases) {
  const r = await search(c);
  const types = Object.keys(r.merged_by_type);
  console.log(`\n[${c.kw}] total=${r.total} types=${types.length} ad=${r.dropped.ad} dup=${r.dropped.duplicate}`);
  console.log('  type counts:', types.map(t => `${t}:${r.merged_by_type[t].length}`).join(' '));
  const first = r.merged_by_type.quark?.[0];
  if (first) {
    console.log('  first:', first.note.slice(0, 42), '| state:', first._state, '| meta:', JSON.stringify(first.meta));
  }
}

try {
  await search({ kw: 'error' });
  console.log('\n[error] 未抛错 —— 失败');
} catch (e) {
  console.log('\n[error] 正确抛出:', e.message);
}

const r = await search({ kw: '流浪地球2' });
const link = r.merged_by_type.quark?.[0];
if (link) {
  const res = await acquire(link);
  console.log('\n[acquire]', JSON.stringify(res));
}