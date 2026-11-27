import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanMerged } from '../src/server/lib/search.mjs';

test('过滤广告链接', () => {
  const r = cleanMerged({
    quark: [
      { url: 'https://pan.quark.cn/s/aaa', note: '流浪地球2 2023 4K HDR' },
      { url: 'https://pan.quark.cn/s/bbb', note: '加微信 vx12345 进群领 100T 资源' },
    ],
  }, '流浪地球2');

  assert.equal(r.dropped.ad, 1);
  assert.equal(r.total, 1);
  assert.equal(r.merged.quark.length, 1);
});

test('同一资源带/不带提取码视为重复，且保留提取码', () => {
  const r = cleanMerged({
    quark: [
      { url: 'https://pan.quark.cn/s/same', note: 'A 4K' },
      { url: 'https://pan.quark.cn/s/same?pwd=1234', note: 'A 4K 备用' },
    ],
  }, 'A');

  assert.equal(r.dropped.duplicate, 1);
  assert.equal(r.total, 1);
  assert.equal(r.merged.quark[0].password, '1234');
  assert.ok(r.merged.quark[0].url.includes('pwd=1234'));
});

test('不同网盘同链接不误删', () => {
  const r = cleanMerged({
    quark: [{ url: 'https://pan.quark.cn/s/x', note: '同名资源' }],
    baidu: [{ url: 'https://pan.quark.cn/s/x', note: '同名资源' }],
  }, '同名');

  assert.equal(r.total, 2);
  assert.equal(r.dropped.duplicate, 0);
});

test('解析分辨率 / 编码 / 质量', () => {
  const r = cleanMerged({
    quark: [{ url: 'https://pan.quark.cn/s/m', note: '某电影 2024 2160P 蓝光 REMUX H.265 中英字幕' }],
  }, '某电影');

  const item = r.merged.quark[0];
  assert.deepEqual(item.meta.resolution, ['4K']);
  assert.equal(item.meta.quality, '蓝光');
  assert.equal(item.meta.codec, 'H.265');
  assert.equal(item.meta.lang, '中英字幕');
  assert.equal(item.meta.year, '2024');
});

test('高质量条目排在前', () => {
  const r = cleanMerged({
    quark: [
      { url: 'https://pan.quark.cn/s/low', note: '某电影 720P' },
      { url: 'https://pan.quark.cn/s/high', note: '某电影 8K 蓝光原盘 HDR' },
    ],
  }, '某电影');

  assert.equal(r.merged.quark[0].url, 'https://pan.quark.cn/s/high');
});

test('保留提取码', () => {
  const r = cleanMerged({
    baidu: [{ url: 'https://pan.baidu.com/s/1abc?pwd=x9k2', note: '某剧 全36集 1080P', password: '' }],
  }, '某剧');

  assert.equal(r.merged.baidu[0].password, 'x9k2');
});

test('空输入返回空结构', () => {
  const r = cleanMerged({}, 'x');
  assert.equal(r.total, 0);
  assert.deepEqual(r.merged, {});
  assert.deepEqual(r.dropped, { ad: 0, duplicate: 0 });
});

test('magnet / ed2k 保留原协议', () => {
  const r = cleanMerged({
    magnet: [{ url: 'magnet:?xt=urn:btih:abc', note: '某资源 4K' }],
    ed2k: [{ url: 'ed2k://|file|a.mkv|123|hash|/', note: '某资源 1080P' }],
  }, '某资源');

  assert.ok(r.merged.magnet[0].url.startsWith('magnet:?xt=urn:btih:'));
  assert.ok(r.merged.ed2k[0].url.startsWith('ed2k://'));
});