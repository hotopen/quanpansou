/** 搜索联想：防抖请求、键盘导航、点击选择 */

import { suggest } from './api.js';
import { escapeHtml, debounce } from './util.js';

export function initSuggestBox({ input, box, clearBtn, onPick }) {
  if (!input || !box) return { close() {} };

  let items = [];
  let active = -1;
  let lastQuery = '';
  let ac = null;
  let open = false;

  function close() {
    box.setAttribute('hidden', '');
    box.innerHTML = '';
    items = [];
    active = -1;
    open = false;
  }

  function setActive(i) {
    active = i;
    box.querySelectorAll('.suggest-item').forEach((el, idx) => {
      el.classList.toggle('active', idx === i);
    });
    if (i >= 0) {
      const el = box.querySelectorAll('.suggest-item')[i];
      if (el) el.scrollIntoView({ block: 'nearest' });
    }
  }

  function pick(word) {
    input.value = word;
    close();
    if (typeof onPick === 'function') onPick(word);
  }

  async function fetchFor(q) {
    if (ac) ac.abort();
    ac = new AbortController();
    try {
      const list = await suggest(q);
      if (q !== input.value.trim()) return;
      items = list;
      active = -1;
      if (!items.length) { close(); return; }
      box.innerHTML = items.map((it, i) => `
        <a class="suggest-item${i === active ? ' active' : ''}" data-idx="${i}" role="option">
          <svg class="ic"><use href="#i-search"/></svg>
          <span class="suggest-word">${escapeHtml(it.word)}</span>
        </a>`).join('');
      box.removeAttribute('hidden');
      open = true;
    } catch (e) {
      if (e.name !== 'AbortError') close();
    }
  }

  const run = debounce(q => fetchFor(q), 150);

  input.addEventListener('input', () => {
    const q = input.value.trim();
    if (!q) { lastQuery = ''; close(); return; }
    if (q === lastQuery) return;
    lastQuery = q;
    run(q);
  });

  input.addEventListener('keydown', e => {
    if (!open || !items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((active + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((active - 1 + items.length) % items.length);
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      pick(items[active].word);
    } else if (e.key === 'Escape') {
      close();
    }
  });

  box.addEventListener('click', e => {
    const el = e.target.closest('[data-idx]');
    if (!el) return;
    const it = items[Number(el.dataset.idx)];
    if (it?.word) pick(it.word);
  });

  document.addEventListener('click', e => {
    if (e.target === input || box.contains(e.target) || (clearBtn && clearBtn.contains(e.target))) return;
    close();
  });

  const form = input.form;
  if (form) form.addEventListener('submit', () => { close(); });

  return { close };
}