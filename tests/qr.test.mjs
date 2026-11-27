import test from 'node:test';
import assert from 'node:assert/strict';

import { qrMatrix, qrPng, isEncodableUrl } from '../src/server/lib/qr.mjs';

/* 纯函数：不写文件、不联网 */

test('矩阵是正方形，36 字节的夸克链接落在版本 3（29×29）', () => {
  const m = qrMatrix('https://pan.quark.cn/s/0e0f8dd14403');
  assert.equal(m.length, 29);
  assert.ok(m.every(row => row.length === 29));
});

test('矩阵至少包含三个定位角', () => {
  const m = qrMatrix('https://a.cn/x');
  const n = m.length;
  // 左上角 7×7 的定位图案：外框全黑 + 中间 3×3 黑
  assert.equal(m[0][0], 1);
  assert.equal(m[3][3], 1);
  assert.equal(m[1][1], 0);
  assert.equal(m[0][n - 1], 1);
  assert.equal(m[n - 1][0], 1);
});

test('空内容直接拒绝', () => {
  assert.throws(() => qrMatrix(''), /为空/);
});

test('超长内容直接拒绝', () => {
  assert.throws(() => qrMatrix('https://a.cn/' + 'x'.repeat(600)), /过长/);
});

test('PNG 签名与 IHDR 尺寸正确', () => {
  const { png, size } = qrPng('https://pan.quark.cn/s/0e0f8dd14403', { size: 240, margin: 4 });
  assert.equal(png.slice(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), size);
  assert.equal(png.readUInt32BE(20), size);
  // 位深 8、灰度（0）、非隔行
  assert.equal(png[24], 8);
  assert.equal(png[25], 0);
});

test('同内容生成结果稳定（无随机性）', () => {
  const a = qrPng('https://a.cn/1', { size: 200 });
  const b = qrPng('https://a.cn/1', { size: 200 });
  assert.ok(a.png.equals(b.png));
});

test('size 被夹到安全范围，边长按模块整数倍取整', () => {
  const small = qrPng('https://a.cn/1', { size: 10 });
  assert.ok(small.scale >= 1);
  // 边长 = 模块数 × 每模块像素 + 两侧留白（默认 margin 4）
  assert.equal(small.size, small.modules * small.scale + 8);

  const huge = qrPng('https://a.cn/1', { size: 99999 });
  assert.ok(huge.size <= 600);
  assert.equal((huge.size - 8) % huge.scale, 0);
});

test('只接受 http(s) URL', () => {
  assert.equal(isEncodableUrl('https://pan.quark.cn/s/abc'), true);
  assert.equal(isEncodableUrl('http://127.0.0.1:8788/x'), true);
  assert.equal(isEncodableUrl('javascript:alert(1)'), false);
  assert.equal(isEncodableUrl('data:text/html,<script>'), false);
  assert.equal(isEncodableUrl('file:///c:/secret'), false);
  assert.equal(isEncodableUrl('not a url'), false);
  assert.equal(isEncodableUrl(''), false);
});