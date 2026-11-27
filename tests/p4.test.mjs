import test from 'node:test';
import assert from 'node:assert/strict';

import { canCheck, checkMany } from '../src/server/lib/check.mjs';

/* 只测不触发 CLI / DB 的纯逻辑部分 */

test('只有夸克支持真实链接检测', () => {
  assert.equal(canCheck('quark'), true);
  for (const t of ['baidu', 'ali', 'uc', 'pikpak', 'xunlei', 'magnet', 'ed2k', '']) {
    assert.equal(canCheck(t), false, t);
  }
});

test('空入参直接返回空数组，不发起任何检测', async () => {
  assert.deepEqual(await checkMany([]), []);
  assert.deepEqual(await checkMany(null), []);
  assert.deepEqual(await checkMany(undefined), []);
});

test('缺少 id 与 url 的条目被过滤，不产生检测', async () => {
  assert.deepEqual(await checkMany([{}, { id: 0 }, null]), []);
});