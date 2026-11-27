/** 服务入口：HTTP + 静态 + API */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, publicConfig } from './config.mjs';
import {
  initDb, closeDb, getDb, getActiveAccount, getSealedBuckets, getResource,
  capacitySeries, dailyTransferStats, dailyClickStats, transferStateCounts,
  listTransfers, countTransfersFiltered, shareStats, setResourceBlocked,
  insertCapacitySample, pruneCapacitySamples, logEvent,
  cacheOverview, cachePurge,
} from './db.mjs';
import { createApp, hitRate, setAdminCookie, clearAdminCookie } from './http.mjs';
import {
  login as adminLogin, logout as adminLogout, authDisabled, describeAuth,
  loadCredentials, changePassword, mustChangePassword,
} from './lib/auth.mjs';
import {
  pansouHealth, pansouSearch, effectiveConfig, saveConfig, resetConfig,
  listSources, saveSources, resetSources,
} from './lib/pansou.mjs';
import { search, cleanMerged } from './lib/search.mjs';
import { enabledCloudTypes, saveEnabledCloudTypes, resetEnabledCloudTypes, cloudTypeOptions } from './lib/cloud-gate.mjs';
import { suggest } from './lib/hotwords.mjs';
import { acquire, jobView, queueStats, syncAccount, setQueuePaused, pauseInfo } from './lib/transfer.mjs';
import { capacityState, bucketOverflow, rotateBuckets } from './lib/capacity.mjs';
import { checkMany } from './lib/check.mjs';
import { cleanBucket } from './lib/cleanup.mjs';
import { cookieStatus, loadCookie } from './lib/quark-web.mjs';
import { startQrLogin, pollQrLogin, cancelQrLogin, sessionState as qrSessionState, qrLoginAvailable } from './lib/quark-qrlogin.mjs';
import { loginWithToken, revokeAuth, AUTH_GUIDE } from './lib/quark-auth.mjs';
import { fillDays, sumDaily, sinceIso, paginate } from './lib/admin.mjs';
import { qrPng, isEncodableUrl } from './lib/qr.mjs';
import { CLOUD_TYPES } from '../../public/js/icons.js';

initDb(config.dbPath);

/** 账号探活 + 容量采样（报表容量曲线靠它） */
async function syncAndSample() {
  const q = await syncAccount();
  if (q.ok) {
    const acct = getActiveAccount();
    if (acct) {
      const cap = capacityState(acct);
      insertCapacitySample({
        capacity: acct.capacity_bytes,
        used: acct.used_bytes,
        ratio: cap.ratio,
      });
    }
  }
  return q;
}

function healthHandler() {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS c FROM resources').get();
  const acct = getActiveAccount();
  const cap = capacityState(acct);

  return (async () => {
    const pansou = await pansouHealth();
    return {
      status: 'ok',
      uptime_s: Math.round(process.uptime()),
      pansou,
      quark: {
        ok: acct?.health === 'ok',
        health: acct?.health || 'unknown',
        nickname: acct?.nickname || null,
        vip: acct?.vip_type || null,
      },
      db: { resources: row?.c || 0 },
      capacity: acct
        ? { total: acct.capacity_bytes, used: acct.used_bytes, quota: acct.quota_bytes, ratio: cap.ratio, state: cap.state }
        : null,
      buckets: bucketOverflow(),
      quarkWeb: {
        cookie_loaded: cookieStatus().loaded,
        cookie_keys: cookieStatus().keys,
        cleanup_enabled: config.cleanupEnabled,
      },
      queue: queueStats(),
      stage: 'P7',
    };
  })();
}

const routes = [
  {
    method: 'GET',
    path: '/api/health',
    handler: healthHandler,
    limit: { max: 120 },
  },
  {
    method: 'GET',
    path: '/api/cloud-types',
    handler: () => {
      const open = new Set(enabledCloudTypes());
      return {
        list: CLOUD_TYPES.map(t => ({
          id: t.id,
          name: t.name,
          short_name: t.short,
          color: t.color,
          icon_letter: t.letter,
          enabled: open.has(t.id),
          transfer_enabled: t.id === 'quark',
        })),
        enabled: [...open],
      };
    },
    limit: { max: 120 },
  },
  {
    method: 'GET',
    path: '/api/qr.png',
    handler: ({ url, res }) => {
      const data = url.searchParams.get('data') || '';
      if (!isEncodableUrl(data)) {
        const e = new Error('二维码内容必须是 http(s) 链接');
        e.code = 4001;
        e.publicMessage = '二维码内容必须是 http(s) 链接';
        throw e;
      }
      const { png } = qrPng(data, {
        size: Number(url.searchParams.get('size')) || 240,
        margin: 4,
      });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': png.length,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(png);
    },
    limit: { max: 120 },
  },
  {
    method: 'POST',
    path: '/api/search',
    handler: async ({ body }) => {
      const kw = body?.kw;
      const cloudTypes = Array.isArray(body?.cloud_types) ? body.cloud_types : undefined;
      const refresh = body?.refresh === true;
      return search({ kw, cloudTypes, refresh });
    },
    limit: { max: config.rateMaxSearch },
  },
  {
    method: 'GET',
    path: '/api/suggest',
    handler: ({ url }) => {
      const q = url.searchParams.get('q') || '';
      return { list: suggest(q) };
    },
    limit: { max: config.rateMaxSuggest },
  },
  {
    method: 'POST',
    path: '/api/resource/:id/acquire',
    handler: ({ params, body }) => acquire({ resourceId: params.id, source: body?.source || 'web' }),
    limit: { max: config.rateMaxAcquire },
  },
  {
    method: 'GET',
    path: '/api/jobs/:id',
    handler: ({ params }) => jobView(params.id),
    limit: { max: 240 },
  },
  {
    method: 'POST',
    path: '/api/check/links',
    handler: async ({ body }) => ({ list: await checkMany(body?.items) }),
    limit: { max: config.rateMaxCheck },
  },
  {
    method: 'POST',
    path: '/api/admin/cleanup/run',
    auth: 'admin',
    handler: async ({ body }) => {
      // 鉴权已由 auth:'admin' 保证：本机直连 / 登录会话 / Bearer ADMIN_TOKEN
      // （ADMIN_AUTH=off 时 checkAdminAuth 自身就要求本机 IP）
      const dryRun = body?.dry !== false; // 默认 dry-run
      // 先查二次确认，再查开关：否则开关一开，少了 confirm 也会直接删
      if (!dryRun && body?.confirm !== 'DELETE') {
        const e = new Error('真删需二次确认');
        e.code = 4001;
        e.publicMessage = '真删需在请求体里带 {"confirm":"DELETE"}';
        throw e;
      }
      if (!dryRun && !config.cleanupEnabled) {
        const e = new Error('回收开关未开启');
        e.code = 2003;
        e.publicMessage = '回收开关未开启（需 CLEANUP_ENABLED=1）';
        throw e;
      }

      const targets = body?.path
        ? [{ path: body.path }]
        : getSealedBuckets(3).map(b => ({ bucketId: b.id, path: b.path }));

      if (!targets.length) return { list: [], note: '没有 sealed 桶' };

      const results = [];
      for (const t of targets) {
        try {
          results.push(await cleanBucket({ ...t, dryRun }));
        } catch (e) {
          results.push({ ...t, error: e.publicMessage || e.message });
          break; // 失败即停
        }
      }
      return { dryRun, list: results };
    },
    limit: { max: 10 },
  },

  /* ------------------------- 夸克账号接入（两套通道） ------------------------- */

  {
    // 当前两套通道的状态总览
    method: 'GET',
    path: '/api/admin/quark/status',
    auth: 'admin',
    handler: () => {
      const acct = getActiveAccount();
      const ck = cookieStatus();
      const qr = qrSessionState();
      return {
        // 通道 A：官方 Skill（CLI + 授权码）
        skill: {
          available: true,
          bound: acct?.health === 'ok',
          health: acct?.health || 'unknown',
          nickname: acct?.nickname || null,
          vip: acct?.vip_type || null,
          vip_expire_at: acct?.vip_expire_at || null,
          auth_guide: AUTH_GUIDE,
        },
        // 通道 B：网页 Cookie
        web: {
          loaded: ck.loaded,
          keys: ck.keys,
          has_pus: ck.has_pus,
          has_puus: ck.has_puus,
          error: ck.error || null,
          qr_available: qrLoginAvailable(),
          qr_session: qr,
        },
        cleanup_enabled: config.cleanupEnabled,
      };
    },
    limit: { max: 120 },
  },
  {
    // 通道 A：授权码登录
    method: 'POST',
    path: '/api/admin/quark/login-token',
    auth: 'admin',
    handler: async ({ body }) => {
      const r = await loginWithToken(body?.token);
      logEvent('quark_login_token', null, { source: 'admin' });
      // 登录后立刻刷新账号信息
      const q = await syncAndSample();
      return { ...r, account: { ok: q.ok, nickname: q.nickname, vip: q.vip, capacity: q.capacity, used: q.used } };
    },
    limit: { max: 10 },
  },
  {
    // 通道 A：取消授权（返回解绑地址）
    method: 'POST',
    path: '/api/admin/quark/revoke',
    auth: 'admin',
    handler: async () => {
      const r = await revokeAuth();
      logEvent('quark_revoke', null, { source: 'admin' });
      return r;
    },
    limit: { max: 10 },
  },
  {
    // 通道 B：发起扫码，返回二维码 data URL
    method: 'POST',
    path: '/api/admin/quark/qr/start',
    auth: 'admin',
    handler: async () => startQrLogin(),
    limit: { max: 10 },
  },
  {
    // 通道 B：轮询扫码结果（前端每秒一次）
    method: 'GET',
    path: '/api/admin/quark/qr/poll',
    auth: 'admin',
    handler: async () => pollQrLogin(),
    limit: { max: 240 },
  },
  {
    // 通道 B：取消扫码
    method: 'POST',
    path: '/api/admin/quark/qr/cancel',
    auth: 'admin',
    handler: async () => cancelQrLogin(),
    limit: { max: 20 },
  },
  {
    // 通道 B：粘贴 Cookie（主路径，零依赖）
    method: 'POST',
    path: '/api/admin/quark/cookie',
    auth: 'admin',
    handler: ({ body }) => {
      const raw = String(body?.cookie || '').trim();
      if (!raw) {
        const e = new Error('Cookie 不能为空');
        e.code = 4001;
        e.publicMessage = 'Cookie 不能为空';
        throw e;
      }
      if (!raw.includes('__pus')) {
        const e = new Error('缺少 __pus');
        e.code = 4001;
        e.publicMessage = 'Cookie 里必须包含 __pus（__puus 不是每次都有，可以不带）';
        throw e;
      }
      if (raw.length > 8000) {
        const e = new Error('Cookie 过长');
        e.code = 4001;
        e.publicMessage = 'Cookie 过长，请只粘贴 __pus / __puus 等关键项';
        throw e;
      }

      const p = config.quarkCookiePath;
      fs.mkdirSync(path.dirname(p), { recursive: true });
      // 统一成单行 `k=v; k=v`，兼容用户从浏览器整段粘贴（可能带换行）
      const header = raw.split(/[\r\n;]+/).map(s => s.trim()).filter(Boolean).join('; ');
      fs.writeFileSync(p, header, { mode: 0o600 });

      const ck = loadCookie();
      logEvent('quark_cookie_set', null, { source: 'admin', keys: ck.keys });
      return { ok: true, loaded: ck.loaded, keys: ck.keys, has_pus: ck.has_pus, has_puus: ck.has_puus };
    },
    limit: { max: 10 },
  },

  /* ------------------------------ P6 管理后台 ------------------------------ */

  {
    method: 'POST',
    path: '/api/admin/login',
    handler: ({ body, res, ip }) => {
      if (!hitRate(`login|${ip}`, 5, 60_000)) {
        const e = new Error('尝试次数过多');
        e.code = 2006;
        e.publicMessage = '尝试次数过多，请 1 分钟后再试';
        throw e;
      }
      if (authDisabled()) {
        const e = new Error('登录已关闭');
        e.code = 4003;
        e.publicMessage = '服务端已关闭登录（ADMIN_AUTH=off），本机直接访问即可';
        throw e;
      }
      const token = adminLogin(body?.user, body?.pass);
      if (!token) {
        const e = new Error('账号或密码错误');
        e.code = 4003;
        e.publicMessage = '账号或密码错误';
        throw e;
      }
      setAdminCookie(res, token);
      return { ok: true, user: loadCredentials().user, must_change_password: mustChangePassword() };
    },
    limit: { max: 20 },
  },
  {
    method: 'POST',
    path: '/api/admin/logout',
    handler: ({ session, res }) => {
      if (session?.token) adminLogout(session.token);
      clearAdminCookie(res);
      return { ok: true };
    },
    limit: { max: 20 },
  },
  {
    // 改密：必须已登录（初始密码状态下也放行，见 http.mjs 的豁免表）
    method: 'POST',
    path: '/api/admin/password',
    auth: 'admin',
    handler: ({ body, session }) => {
      const r = changePassword({
        oldPass: body?.old,
        newPass: body?.next,
        keepToken: session?.token,
      });
      if (!r.ok) {
        const e = new Error(r.error);
        e.code = 4001;
        e.publicMessage = r.error;
        throw e;
      }
      logEvent('admin_password_changed', null, { source: 'admin' });
      return { ok: true, user: r.user };
    },
    limit: { max: 10 },
  },
  {
    // 未登录也要能查，所以不加 auth: 'admin'
    method: 'GET',
    path: '/api/admin/session',
    handler: ({ session }) => ({
      authed: Boolean(session),
      user: session?.user || null,
      auth_disabled: authDisabled(),
      must_change_password: Boolean(session) && mustChangePassword(),
    }),
    limit: { max: 120 },
  },

  {
    method: 'GET',
    path: '/api/admin/stats',
    auth: 'admin',
    handler: async ({ url }) => {
      const days = Number(url.searchParams.get('days')) || 7;
      const from = sinceIso(days);
      const daily = fillDays(dailyTransferStats(from), dailyClickStats(from), days);
      const acct = getActiveAccount();
      const cap = capacityState(acct);
      const pansou = await pansouHealth();
      const resCount = getDb().prepare('SELECT COUNT(*) AS c FROM resources').get();

      return {
        days,
        range: { from: daily[0]?.day || null, to: daily.at(-1)?.day || null },
        daily,
        totals: sumDaily(daily),
        resources: Number(resCount?.c || 0),
        shares: shareStats(),
        states: transferStateCounts(),
        capacity: {
          current: acct
            ? {
                capacity: acct.capacity_bytes,
                used: acct.used_bytes,
                quota: acct.quota_bytes,
                ratio: cap.ratio,
                state: cap.state,
              }
            : null,
          series: capacitySeries(from, 600).map(s => ({
            at: s.at,
            ratio: s.ratio,
            used: s.used_bytes,
            capacity: s.capacity_bytes,
          })),
        },
        account: acct
          ? {
              nickname: acct.nickname,
              vip: acct.vip_type,
              health: acct.health,
              vip_expire_at: acct.vip_expire_at,
              last_checked_at: acct.last_checked_at,
            }
          : null,
        buckets: bucketOverflow(),
        queue: queueStats(),
        pansou,
        cookie: { loaded: cookieStatus().loaded, keys: cookieStatus().keys, cleanup_enabled: config.cleanupEnabled },
        cleanup_enabled: config.cleanupEnabled,
      };
    },
    limit: { max: 60 },
  },
  {
    method: 'GET',
    path: '/api/admin/transfers',
    auth: 'admin',
    handler: ({ url }) => {
      const state = url.searchParams.get('state') || null;
      const total = countTransfersFiltered(state);
      const pg = paginate({
        page: Number(url.searchParams.get('page')) || 1,
        size: Number(url.searchParams.get('size')) || 20,
        total,
      });
      return { ...pg, total, state, list: listTransfers({ state, offset: pg.offset, limit: pg.size }) };
    },
    limit: { max: 60 },
  },
  {
    method: 'POST',
    path: '/api/admin/pause',
    auth: 'admin',
    handler: ({ body }) => {
      const paused = body?.paused !== false;
      const info = setQueuePaused({
        paused,
        minutes: body?.minutes,
        reason: body?.reason || 'manual',
      });
      return { ...info, queue: queueStats() };
    },
    limit: { max: 20 },
  },
  {
    method: 'POST',
    path: '/api/admin/resources/:id/block',
    auth: 'admin',
    handler: ({ params, body }) => {
      const id = Number(params.id);
      if (!getResource(id)) {
        const e = new Error('资源不存在');
        e.code = 2001;
        e.publicMessage = '资源不存在';
        throw e;
      }
      const blocked = body?.blocked !== false;
      const row = setResourceBlocked(id, blocked);
      logEvent(blocked ? 'resource_blocked' : 'resource_unblocked', id, { source: 'admin' });
      return row;
    },
    limit: { max: 60 },
  },
  {
    method: 'POST',
    path: '/api/admin/account/sync',
    auth: 'admin',
    handler: async () => {
      const q = await syncAndSample();
      return { ok: q.ok, health: q.health, nickname: q.nickname, capacity: q.capacity, used: q.used };
    },
    limit: { max: 10 },
  },

  /* ------------------------- 搜索源 PanSou ------------------------- */

  {
    // 状态总览：健康 + 生效参数 + 缓存概况（每次调用都实时探活，「重新探活」就是再调一次）
    method: 'GET',
    path: '/api/admin/pansou/status',
    auth: 'admin',
    handler: async () => {
      const cfg = effectiveConfig();
      const health = await pansouHealth();
      return {
        config: cfg,
        health,
        cache: {
          ...cacheOverview(10),
          ttl_min: config.cacheTtlMin,
          max_kw_len: config.cacheMaxKwLen,
        },
      };
    },
    limit: { max: 120 },
  },
  {
    // 源列表全量替换。多个源按「并发聚合 + 跨源去重」使用，任一失败不影响整体。
    method: 'POST',
    path: '/api/admin/pansou/sources',
    auth: 'admin',
    handler: ({ body }) => {
      if (body?.reset) {
        const sources = resetSources();
        logEvent('pansou_sources_reset', null, { source: 'admin' });
        console.log('[pansou] 源列表已恢复默认');
        return { sources, origin: 'env' };
      }
      const sources = saveSources(body?.sources);
      logEvent('pansou_sources', null, {
        source: 'admin',
        count: sources.length,
        bases: sources.map(s => s.base),
      });
      console.log(`[pansou] 源列表已更新：${sources.map(s => `${s.name}=${s.base}${s.enabled ? '' : '(停用)'}`).join('，')}`);
      return { sources, origin: 'admin' };
    },
    limit: { max: 30 },
  },
  {
    // 改频道 / 插件 / 超时 / 重试。写 settings，立即生效，重启不丢。
    method: 'POST',
    path: '/api/admin/pansou/config',
    auth: 'admin',
    handler: ({ body }) => {
      if (body?.reset) {
        const cfg = resetConfig();
        logEvent('pansou_config_reset', null, { source: 'admin', channels: cfg.channels });
        console.log('[pansou] 参数已恢复默认');
        return cfg;
      }
      const cfg = saveConfig(body || {});
      logEvent('pansou_config', null, {
        source: 'admin',
        channels: cfg.channels,
        plugins: cfg.plugins,
        timeout_ms: cfg.timeout_ms,
        retries: cfg.retries,
      });
      console.log(`[pansou] 参数已更新：频道 ${cfg.channels.join(',') || '默认'}，超时 ${cfg.timeout_ms}ms，重试 ${cfg.retries}`);
      return cfg;
    },
    limit: { max: 30 },
  },
  {
    // 试搜：直接回源、不读也不写缓存、不落库 —— 只用来判断「这个词搜不搜得到」
    method: 'POST',
    path: '/api/admin/pansou/test',
    auth: 'admin',
    handler: async ({ body }) => {
      const kw = String(body?.kw || '').trim();
      if (!kw) {
        const e = new Error('请输入关键词');
        e.code = 1002;
        e.publicMessage = '请输入关键词';
        throw e;
      }
      if (kw.length > config.cacheMaxKwLen) {
        const e = new Error('关键词过长');
        e.code = 1002;
        e.publicMessage = `关键词最长 ${config.cacheMaxKwLen} 个字符`;
        throw e;
      }

      const t0 = Date.now();
      const upstream = await pansouSearch({ kw, refresh: true });
      const upstreamMs = Date.now() - t0;

      const { merged, total, dropped } = cleanMerged(upstream.merged_by_type, kw);

      const upstreamByType = {};
      for (const [type, list] of Object.entries(upstream.merged_by_type || {})) {
        if (Array.isArray(list)) upstreamByType[type] = list.length;
      }

      const byType = {};
      const samples = [];
      for (const [type, list] of Object.entries(merged)) {
        byType[type] = list.length;
        for (const it of list.slice(0, 3)) {
          samples.push({ disk_type: type, title: it.note, url: it.url, passcode: it.passcode || '' });
        }
      }

      return {
        kw,
        elapsed_ms: Date.now() - t0,
        upstream_ms: upstreamMs,
        upstream_total: upstream.total,
        upstream_by_type: upstreamByType,
        total,
        by_type: byType,
        dropped,
        sources: upstream.sources,
        config: effectiveConfig(),
        samples: samples.slice(0, 15),
      };
    },
    limit: { max: 30 },
  },
  {
    // 清搜索缓存：mode=expired 只删过期的，mode=all 全清
    method: 'POST',
    path: '/api/admin/pansou/cache/clear',
    auth: 'admin',
    handler: ({ body }) => {
      const mode = body?.mode === 'all' ? 'all' : 'expired';
      const removed = cachePurge({ onlyExpired: mode !== 'all' });
      logEvent('search_cache_clear', null, { source: 'admin', mode, removed });
      return { mode, removed, cache: cacheOverview(10) };
    },
    limit: { max: 30 },
  },

  /* ------------------------- 站点开放网盘类型 ------------------------- */

  {
    method: 'GET',
    path: '/api/admin/cloud-types',
    auth: 'admin',
    handler: () => ({
      enabled: enabledCloudTypes(),
      options: cloudTypeOptions(),
    }),
    limit: { max: 120 },
  },
  {
    // 全量替换开放列表。没开放的类型照样落库，只是不下发。
    method: 'POST',
    path: '/api/admin/cloud-types',
    auth: 'admin',
    handler: ({ body }) => {
      if (body?.reset) {
        const enabled = resetEnabledCloudTypes();
        logEvent('cloud_types_reset', null, { source: 'admin', enabled });
        console.log(`[cloud] 开放类型已恢复默认：${enabled.join(',')}`);
        return { enabled, options: cloudTypeOptions() };
      }
      const enabled = saveEnabledCloudTypes(body?.types);
      logEvent('cloud_types', null, { source: 'admin', enabled });
      console.log(`[cloud] 开放类型已更新：${enabled.join(',')}`);
      return { enabled, options: cloudTypeOptions() };
    },
    limit: { max: 30 },
  },
];

const handle = createApp({
  routes,
  options: { rateWindowMs: config.rateWindowMs },
});

const server = http.createServer(handle);

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[fatal] 端口 ${config.port} 已被占用，请设置 PORT 环境变量换一个端口`);
  } else {
    console.error('[fatal] HTTP 服务错误：', err);
  }
  process.exit(1);
});

server.listen(config.port, config.host, async () => {
  console.log('──────────────────────────────────────────────');
  console.log('全盘搜索服务已启动');
  console.log(`  前端 + API : http://${config.host}:${config.port}/`);
  console.log(`  数据库     : ${config.dbPath}`);
  const enabledSources = listSources().filter(s => s.enabled);
  console.log(`  PanSou     : ${enabledSources.length} 个源 · ${enabledSources.map(s => s.base).join(', ') || '未配置'}`);
  console.log(`  缓存 TTL   : ${config.cacheTtlMin} 分钟`);
  console.log('──────────────────────────────────────────────');

  const h = await pansouHealth();
  const srcs = (h.sources || []).map(s => `${s.name}${s.ok ? '' : '✗'}`).join(',');
  if (h.ok) {
    console.log(`[pansou] ${h.alive}/${h.total} 个源可用（${srcs}），最快延迟 ${h.latency_ms}ms，频道 ${(h.channels || []).join(',') || '默认'}`);
  } else {
    console.warn(`[pansou] 全部源不可用（${srcs || '未配置'}）：${h.error || '未启动'}。搜索会返回 1001，可先启动 PanSou。`);
  }

  // 夸克账号探活（失败不影响服务启动，转存会自动降级）
  const q = await syncAndSample();
  if (q.ok) {
    console.log(`[quark] 正常：${q.nickname}（${q.vip}），容量 ${(q.capacity / 2 ** 40).toFixed(2)} TB，已用 ${(q.used / 2 ** 40).toFixed(2)} TB`);
  } else {
    console.warn(`[quark] 不可用：${q.error || q.health}。获取资源会降级为原链接。`);
  }

  pruneCapacitySamples(30);

  const p0 = pauseInfo();
  if (p0.paused) console.warn(`[queue] 处于暂停状态（${p0.reason}），剩余 ${Math.ceil(p0.remain_ms / 60000)} 分钟`);

  setInterval(() => {
    syncAndSample().catch(e => console.warn('[quark] 探活失败：', e.message));
  }, config.accountSyncMin * 60_000).unref();

  // 桶轮转：写新读旧，封掉的桶等 P4 的删除模块回收
  const rot = rotateBuckets();
  console.log(`[bucket] 当前写入桶 ${rot.current}（open ${rot.open} / sealed ${rot.sealed}）`);
  setInterval(() => {
    try {
      const r = rotateBuckets();
      const of = bucketOverflow();
      if (of.overflow) {
        console.warn(`[bucket] sealed 桶 ${r.sealed} 个，超过保留上限 ${of.keep_sealed}，需接入回收`);
      }
    } catch (e) {
      console.warn('[bucket] 轮转失败：', e.message);
    }
  }, 10 * 60_000).unref();

  // 网页接口 Cookie（回收模块用）
  const ck = loadCookie();
  if (ck.loaded) {
    console.log(`[cookie] 已加载（${ck.keys.join(', ')}）${config.cleanupEnabled ? '，回收已开启' : '，回收未开启，只做 dry-run'}`);
  } else {
    console.warn(`[cookie] 未加载：${ck.error || '文件不存在'}。删除模块不可用。`);
  }

  // 管理后台账号
  const adm = describeAuth();
  if (!adm.enabled) {
    console.log('[admin] 登录已关闭（ADMIN_AUTH=off），仅本机可访问 /admin.html');
  } else if (adm.must_change) {
    console.log(`[admin] 账号 ${adm.user} 仍在使用初始密码，登录后必须先改密`);
    if (adm.generated) console.log(`[admin] 初始密码：${adm.pass}（已写入 secrets/admin.credentials）`);
    else console.log('[admin] 初始密码：admin123（登录后强制修改）');
  } else {
    console.log(`[admin] 后台登录已启用，账号 ${adm.user}（密码见 secrets/admin.credentials 或 ADMIN_PASS）`);
  }

  // 每 30 分钟检查一次是否该回收
  const CLEANUP_TICK_MS = 30 * 60_000;
  let warnedOverflowAt = 0;

  const cleanupTick = async () => {
    const of = bucketOverflow();
    if (!of.overflow) return;

    const sealed = getSealedBuckets(5);
    const excess = sealed.length - of.keep_sealed;
    if (excess <= 0) return;

    if (!config.cleanupEnabled) {
      if (Date.now() - warnedOverflowAt > 6 * 3600_000) {
        console.warn(`[cleanup] sealed 桶 ${sealed.length} 个已超上限 ${of.keep_sealed}，但回收未开启（CLEANUP_ENABLED=1 才会真删）`);
        warnedOverflowAt = Date.now();
      }
      return;
    }

    for (const b of sealed.slice(0, excess)) {
      try {
        const r = await cleanBucket({ bucketId: b.id, dryRun: false });
        console.log(`[cleanup] ${b.path} 已删 ${r.deleted} 项，释放约 ${(r.bytes / 2 ** 30).toFixed(2)} GB`);
      } catch (e) {
        console.error(`[cleanup] ${b.path} 失败，已停止：${e.message}`);
        break; // 失败即停
      }
    }
  };

  setTimeout(cleanupTick, 30_000);
  setInterval(cleanupTick, CLEANUP_TICK_MS).unref();
});

let closing = false;
function shutdown(sig) {
  if (closing) return;
  closing = true;
  console.log(`\n[exit] 收到 ${sig}，正在关闭...`);
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => {
    closeDb();
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', err => {
  console.error('[uncaught]', err);
});
process.on('unhandledRejection', err => {
  console.error('[unhandledRejection]', err);
});

export { server };