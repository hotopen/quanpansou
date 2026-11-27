import test from 'node:test';
import assert from 'node:assert/strict';

import { bucketPathOf, isBucketPath } from '../src/server/lib/capacity.mjs';
import { QuarkError, isRetryable } from '../src/server/lib/quark.mjs';

/* ------------------------------ 桶位 ------------------------------ */

test('桶路径按 2 小时取整', () => {
  assert.equal(bucketPathOf(new Date(2026, 10, 26, 20, 0)), '/推广中转/2026-11-26-20');
  assert.equal(bucketPathOf(new Date(2026, 10, 26, 21, 59)), '/推广中转/2026-11-26-20');
  assert.equal(bucketPathOf(new Date(2026, 10, 26, 22, 0)), '/推广中转/2026-11-26-22');
  assert.equal(bucketPathOf(new Date(2026, 10, 26, 0, 5)), '/推广中转/2026-11-26-00');
  assert.equal(bucketPathOf(new Date(2026, 10, 26, 9, 59)), '/推广中转/2026-11-26-08');
});

test('桶路径白名单只接受 推广中转 下的时间桶', () => {
  assert.equal(isBucketPath('/推广中转/2026-11-26-20'), true);
  assert.equal(isBucketPath('/推广中转/2026-01-01-00'), true);

  assert.equal(isBucketPath('/推广中转'), false);
  assert.equal(isBucketPath('/推广中转/2026-11-26'), false);
  assert.equal(isBucketPath('/推广中转/2026-11-26-20/子目录'), false);
  assert.equal(isBucketPath('/我的备份/2026-11-26-20'), false);
  assert.equal(isBucketPath('/推广中转/../我的备份'), false);
  assert.equal(isBucketPath(''), false);
  assert.equal(isBucketPath(null), false);
});

/* --------------------------- 错误归类 --------------------------- */

test('链接类错误一律判为不可重试的 invalid_link', () => {
  for (const code of [41006, 41007, 41011, 41012, 41031]) {
    const e = new QuarkError(code, '该链接已被用户取消分享。');
    assert.equal(e.reason, 'invalid_link', `code ${code}`);
    assert.equal(isRetryable(e.reason), false);
  }
});

test('容量/授权/验证码错误不重试，且给出可展示文案', () => {
  const cap = new QuarkError(32003, '主盘空间不足');
  assert.equal(cap.reason, 'capacity');
  assert.equal(isRetryable(cap.reason), false);
  assert.match(cap.publicMessage, /空间不足/);

  const unbound = new QuarkError(-1408, '未完成授权认证');
  assert.equal(unbound.reason, 'unbound');
  assert.equal(isRetryable(unbound.reason), false);

  const captcha = new QuarkError(-403, '触发安全验证，请稍后再试');
  assert.equal(captcha.reason, 'captcha');
  assert.equal(isRetryable(captcha.reason), false);
});

test('未知错误可重试，CLI 解析失败也可重试', () => {
  assert.equal(new QuarkError(-403, 'share failed: unknown').reason, 'unknown');
  assert.equal(isRetryable('unknown'), true);
  assert.equal(new QuarkError(-9001, 'CLI 超时（60000ms）').reason, 'cli_output');
  assert.equal(isRetryable('cli_output'), true);
});