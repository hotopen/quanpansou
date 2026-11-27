import test from 'node:test';
import assert from 'node:assert/strict';

import {
  localDay, dayRange, sinceIso, successRate, fillDays, sumDaily, paginate,
} from '../src/server/lib/admin.mjs';

/* 只测纯函数：不连数据库、不发请求 */

test('dayRange 连续且按本地自然日升序', () => {
  const now = new Date(2026, 10, 26, 10, 0, 0); // 2026-11-26 本地
  const days = dayRange(3, now);
  assert.deepEqual(days, ['2026-11-24', '2026-11-25', '2026-11-26']);
});

test('dayRange 跨月/跨年不倒序', () => {
  const now = new Date(2027, 0, 2, 9, 0, 0);
  assert.deepEqual(dayRange(3, now), ['2026-12-31', '2027-01-01', '2027-01-02']);
});

test('dayRange 的天数被夹在 1–90', () => {
  assert.equal(dayRange(0).length, 1);
  assert.equal(dayRange(-5).length, 1);
  assert.equal(dayRange(500).length, 90);
});

test('localDay 补零', () => {
  assert.equal(localDay(new Date(2026, 0, 5)), '2026-01-05');
});

test('successRate：分母为 0 返回 null，不造假 0%', () => {
  assert.equal(successRate(0, 0), null);
  assert.equal(successRate(null, null), null);
});

test('successRate 只按已完成任务计算', () => {
  assert.equal(successRate(8, 2), 0.8);
  assert.equal(successRate(1, 0), 1);
  assert.equal(successRate(0, 3), 0);
});

test('fillDays 补齐缺数据的日期且顺序稳定', () => {
  const now = new Date(2026, 10, 26, 12, 0, 0);
  const daily = fillDays(
    [{ day: '2026-11-26', created: 5, succeeded: 4, failed: 1, settled: 5, bytes: 100 }],
    [{ day: '2026-11-26', clicks: 9 }],
    3,
    now,
  );

  assert.equal(daily.length, 3);
  assert.deepEqual(daily[0], {
    day: '2026-11-24', created: 0, succeeded: 0, failed: 0, settled: 0, bytes: 0, clicks: 0, success_rate: null,
  });
  assert.equal(daily[2].created, 5);
  assert.equal(daily[2].clicks, 9);
  assert.equal(daily[2].success_rate, 0.8);
});

test('fillDays 忽略区间外的旧数据', () => {
  const now = new Date(2026, 10, 26, 12, 0, 0);
  const daily = fillDays([{ day: '2026-11-01', created: 99, succeeded: 99, failed: 0 }], [], 2, now);
  assert.equal(daily.every(d => d.created === 0), true);
});

test('sumDaily 汇总并重算成功率', () => {
  const total = sumDaily([
    { created: 3, succeeded: 2, failed: 1, settled: 3, bytes: 10, clicks: 1 },
    { created: 1, succeeded: 1, failed: 0, settled: 1, bytes: 5, clicks: 4 },
  ]);
  assert.equal(total.created, 4);
  assert.equal(total.succeeded, 3);
  assert.equal(total.failed, 1);
  assert.equal(total.bytes, 15);
  assert.equal(total.clicks, 5);
  assert.equal(total.success_rate, 0.75);
});

test('paginate 计算偏移与总页数', () => {
  assert.deepEqual(paginate({ page: 2, size: 20, total: 45 }), {
    page: 2, size: 20, offset: 20, pages: 3,
  });
  assert.deepEqual(paginate({ page: 99, size: 20, total: 0 }), {
    page: 99, size: 20, offset: 1960, pages: 1,
  });
});

test('paginate 对非法参数兜底', () => {
  const p = paginate({ page: -1, size: 9999, total: 10 });
  assert.equal(p.page, 1);
  assert.equal(p.size, 200);
  assert.equal(p.offset, 0);
});

test('sinceIso 覆盖完整起始日（多回退一天）', () => {
  const now = new Date(2026, 10, 26, 1, 0, 0);
  const iso = sinceIso(2, now);
  // 2 天 + 1 天缓冲 = 3 天前
  const expected = new Date(now.getTime() - 3 * 86400_000).toISOString();
  assert.equal(iso, expected);
});