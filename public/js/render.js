/** 结果渲染：Tab、列表、标签、状态、空态、分页 */

import { TAB_ORDER, CLOUD_BY_ID, iconUrl, cloudName, cloudShort } from './icons.js';
import { escapeHtml, formatRelativeTime, formatBytes } from './util.js';

const PAGE_SIZE = 30;

const STATE_MAP = {
  ok: { cls: 'state-ok', icon: 'i-yes', text: '有效' },
  bad: { cls: 'state-bad', icon: 'i-no', text: '失效' },
  uncertain: { cls: 'state-uncertain', icon: 'i-question', text: '不确定' },
  pending: { cls: 'state-pending', icon: '', text: '待检测' },
  checking: { cls: 'state-checking', icon: '', text: '检测中' },
};

const TAG_FIELDS = [
  ['resolution', 'tag-reso'],
  ['frameRate', 'tag-fps'],
  ['quality', 'tag-quality'],
  ['year', 'tag-year'],
  ['episodes', 'tag-ep'],
  ['codec', 'tag-codec'],
  ['audio', 'tag-audio'],
  ['lang', 'tag-lang'],
];

export function renderMeta(el, total, dropped) {
  const extra = dropped && (dropped.ad || dropped.duplicate)
    ? ` · 已过滤 ${dropped.ad || 0} 条广告 / ${dropped.duplicate || 0} 条重复`
    : '';
  el.innerHTML = `共 <strong>${total}</strong> 条结果${extra ? `<span style="color:#9ca3af">${extra}</span>` : ''}`;
}

export function availableTabs(merged) {
  return TAB_ORDER.filter(id => merged[id] && merged[id].length);
}

export function renderTabs(el, merged, active) {
  const tabs = availableTabs(merged);
  el.innerHTML = `<div class="tab-box" role="tablist">${tabs.map(id => {
    const t = CLOUD_BY_ID[id] || {};
    return `
      <div class="tab-item${id === active ? ' active' : ''}" data-type="${id}" role="tab"
           tabindex="${id === active ? '0' : '-1'}" aria-selected="${id === active}">
        <span class="tab-name">${escapeHtml(cloudShort(id))}</span>
        <span class="tab-count" style="--c:${t.color || '#cacaca'}"></span>
      </div>`;
  }).join('')}</div>`;
  return tabs;
}

export function renderEmpty(tabbar, tabpanel, hidden = 0) {
  tabbar.innerHTML = '';
  const hiddenTip = hidden > 0
    ? `<div class="empty-tip" style="color:#b45309">另有 ${hidden} 条其他网盘的结果，当前站点暂未开放</div>`
    : '';
  tabpanel.innerHTML = `
    <div class="empty">
      <div class="empty-title">没有找到相关资源</div>
      <div class="empty-tip">试试换个关键词，或检查是否有错别字</div>
      ${hiddenTip}
    </div>`;
}

export function renderError(tabbar, tabpanel, msg) {
  tabbar.innerHTML = '';
  tabpanel.innerHTML = `
    <div class="error-box">
      <div class="error-title">搜索出错</div>
      <div class="error-msg">${escapeHtml(msg)}</div>
      <button class="btn-primary" data-act="retry" style="margin-top:14px;padding:8px 24px">重试</button>
    </div>`;
}

function metaTagsHtml(meta) {
  if (!meta) return '';
  const tags = [];
  for (const [field, cls] of TAG_FIELDS) {
    if (!meta[field]) continue;
    const values = Array.isArray(meta[field]) ? meta[field] : [meta[field]];
    for (const v of values) {
      tags.push(`<span class="link-tag ${cls}">${escapeHtml(v)}</span>`);
      if (tags.length >= 5) break;
    }
    if (tags.length >= 5) break;
  }
  return tags.length ? `<div class="link-tags">${tags.join('')}</div>` : '';
}

function stateBadgeHtml(state) {
  const s = STATE_MAP[state] || STATE_MAP.pending;
  const icon = s.icon ? `<svg class="ic"><use href="#${s.icon}"/></svg>` : '';
  return `<span class="state ${s.cls}">${icon}${s.text}</span>`;
}

export function linkItemHtml(link, idx) {
  const isDirect = link.disk_type === 'magnet' || link.disk_type === 'ed2k';
  const name = cloudName(link.disk_type);
  const time = formatRelativeTime(link.datetime);
  const size = formatBytes(link.size_bytes);
  const suspect = link._state === 'bad' || link._state === 'uncertain';

  const icon = `<div class="link-type"><img src="${iconUrl(link.disk_type)}" alt="${escapeHtml(name)}" loading="lazy"></div>`;

  const action = isDirect
    ? `<button class="btn-primary" data-act="copy" data-idx="${idx}">复制</button>`
    : `<button class="btn-primary" data-act="open" data-idx="${idx}">获取</button>`;

  return `
    <li class="link-item${suspect ? ' suspect' : ''}" data-idx="${idx}" data-rid="${link.id || ''}" data-type="${link.disk_type}" data-state="${escapeHtml(link._state || '')}" tabindex="0" role="button" aria-label="${escapeHtml(link.note || name)}">
      ${icon}
      <div class="link-body">
        <div class="link-note">${escapeHtml(link.note || name + '资源')}</div>
        ${metaTagsHtml(link.meta)}
        <div class="link-meta">
          <div class="link-name">${escapeHtml(name)}${size ? ` · ${escapeHtml(size)}` : ''}</div>
          ${time ? `<div class="link-time">${escapeHtml(time)}</div>` : ''}
        </div>
      </div>
      <div class="link-state">${isDirect ? '' : stateBadgeHtml(link._state)}</div>
      <div class="link-actions">${action}</div>
    </li>`;
}

/** 检测结果回填：更新徽标与 suspect 样式 */
export function refreshLinkState(li, state) {
  if (!li || !li.querySelector('.link-state')) return;
  li.dataset.state = state;
  const suspect = state === 'bad' || state === 'uncertain';
  li.classList.toggle('suspect', suspect);
  li.querySelector('.link-state').innerHTML = stateBadgeHtml(state);
}

/* ---------------- 分页 ---------------- */

const panelState = { links: [], rendered: 0, type: '' };
let observer = null;

function sentinelHtml() {
  const left = panelState.links.length - panelState.rendered;
  if (left <= 0) return '';
  return `<div id="loadMoreSentinel" class="load-more-sentinel">下拉加载更多（还有 ${left} 条）</div>`;
}

function appendNext(el) {
  const list = el.querySelector('.link-list');
  if (!list) return;
  const next = panelState.links.slice(panelState.rendered, panelState.rendered + PAGE_SIZE);
  if (!next.length) return;
  const start = panelState.rendered;
  list.insertAdjacentHTML('beforeend', next.map((l, i) => linkItemHtml(l, start + i)).join(''));
  panelState.rendered += next.length;

  const old = el.querySelector('#loadMoreSentinel');
  if (old) old.remove();
  if (panelState.rendered < panelState.links.length) {
    el.insertAdjacentHTML('beforeend', sentinelHtml());
    observe(el);
  }
}

function observe(el) {
  if (!('IntersectionObserver' in window)) return;
  if (observer) observer.disconnect();
  const target = el.querySelector('#loadMoreSentinel');
  if (!target) return;
  observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) appendNext(el);
  }, { rootMargin: '300px' });
  observer.observe(target);
}

export function renderPanel(el, links, type) {
  if (observer) { observer.disconnect(); observer = null; }
  panelState.links = links || [];
  panelState.rendered = 0;
  panelState.type = type;

  if (!panelState.links.length) {
    el.innerHTML = '<div class="tab-empty">该网盘暂无结果</div>';
    return;
  }

  el.innerHTML = '<ul class="link-list"></ul>';
  appendNext(el);
}

export function getPanelLinks() {
  return panelState.links;
}