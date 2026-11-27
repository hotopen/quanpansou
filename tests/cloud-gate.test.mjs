import test from 'node:test';
import assert from 'node:assert/strict';
import { filterMerged } from '../src/server/lib/cloud-gate.mjs';

const merged = {
  quark: [{ id: 1 }, { id: 2 }],
  baidu: [{ id: 3 }],
  ed2k: [{ id: 4 }, { id: 5 }, { id: 6 }],
};

test('只返回开放的类型，并统计被隐藏的条数', () => {
  const r = filterMerged(merged, new Set(['quark']));
  assert.deepEqual(Object.keys(r.merged), ['quark']);
  assert.equal(r.total, 2);
  assert.equal(r.hidden, 4);
});

test('开放多个类型时保留原始键顺序，计数相加', () => {
  const r = filterMerged(merged, new Set(['quark', 'ed2k']));
  assert.deepEqual(Object.keys(r.merged), ['quark', 'ed2k']);
  assert.equal(r.total, 5);
  assert.equal(r.hidden, 1);
});

test('全部开放时没有隐藏项', () => {
  const r = filterMerged(merged, new Set(['quark', 'baidu', 'ed2k']));
  assert.equal(r.total, 6);
  assert.equal(r.hidden, 0);
});

test('一个都不匹配时 total 为 0，hidden 等于全量', () => {
  const r = filterMerged(merged, new Set(['mobile']));
  assert.equal(r.total, 0);
  assert.equal(r.hidden, 6);
  assert.deepEqual(r.merged, {});
});

test('空数组与非数组不参与计数，也不计入隐藏', () => {
  const r = filterMerged({ quark: [], baidu: null, uc: [{}] }, new Set(['quark', 'baidu', 'uc']));
  assert.deepEqual(Object.keys(r.merged), ['uc']);
  assert.equal(r.total, 1);
  assert.equal(r.hidden, 0);
});

test('空 merged 返回空结构而不是抛错', () => {
  const r = filterMerged({}, new Set(['quark']));
  assert.deepEqual(r.merged, {});
  assert.equal(r.total, 0);
  assert.equal(r.hidden, 0);
});