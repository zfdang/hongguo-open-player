const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  GITHUB_LATEST_API,
  normalizeVersion,
  compareVersions,
  parseLatestRelease,
  fetchLatestRelease,
} = require('../../src/server/native/app-update');

test('GITHUB_LATEST_API 指向当前项目仓库', () => {
  assert.equal(GITHUB_LATEST_API, 'https://api.github.com/repos/zfdang/hongguo-open-player/releases/latest');
});

test('normalizeVersion 提取三段数字并容忍 v 前缀与预发布段', () => {
  assert.deepEqual(normalizeVersion('v1.2.3'), [1, 2, 3]);
  assert.deepEqual(normalizeVersion('1.2.3-rc.1'), [1, 2, 3]);
  assert.deepEqual(normalizeVersion(' v10.0.2 '), [10, 0, 2]);
  assert.equal(normalizeVersion('abc'), null);
  assert.equal(normalizeVersion(''), null);
  assert.equal(normalizeVersion(null), null);
});

test('compareVersions 按三段语义比较', () => {
  assert.equal(compareVersions('1.0.2', '1.0.1'), 1);
  assert.equal(compareVersions('v1.1.0', '1.0.9'), 1);
  assert.equal(compareVersions('1.0.1', '1.0.1'), 0);
  assert.equal(compareVersions('0.9.9', '1.0.0'), -1);
  assert.equal(compareVersions('bad', '1.0.0'), 0);
});

const releasePayload = {
  tag_name: 'v1.13.0',
  body: '## 更新内容\n- 修复切集卡顿',
  html_url: 'https://github.com/zfdang/hongguo-open-player/releases/tag/v1.13.0',
  published_at: '2026-12-01T00:00:00Z',
  assets: [],
};

test('parseLatestRelease 输出版本信息并判定 hasUpdate', () => {
  const info = parseLatestRelease(releasePayload, '1.12.3');
  assert.equal(info.latest, '1.13.0');
  assert.equal(info.tag, 'v1.13.0');
  assert.equal(info.hasUpdate, true);
  assert.equal(info.releaseUrl, releasePayload.html_url);
  assert.equal(info.publishedAt, releasePayload.published_at);
});

test('parseLatestRelease 同版本与降级均判定无更新', () => {
  assert.equal(parseLatestRelease(releasePayload, '1.13.0').hasUpdate, false);
  assert.equal(parseLatestRelease(releasePayload, '1.14.0').hasUpdate, false);
});

test('parseLatestRelease 缺少有效 tag 时抛错', () => {
  assert.throws(() => parseLatestRelease({ tag_name: 'not-a-version' }, '1.0.1'), /有效版本号/);
});

test('parseLatestRelease 缺少 html_url 时回退到 releases/latest', () => {
  const info = parseLatestRelease({ tag_name: 'v1.13.0' }, '1.0.0');
  assert.equal(info.releaseUrl, 'https://github.com/zfdang/hongguo-open-player/releases/latest');
});

test('fetchLatestRelease 非 200 响应抛出 UPDATE_CHECK_FAILED', async () => {
  await assert.rejects(
    fetchLatestRelease(async () => ({ ok: false, status: 403 })),
    /HTTP 403/,
  );
});

test('fetchLatestRelease 注入的 fetch 缺失时报错', async () => {
  // null 不触发默认参数（undefined 才会回退到全局 fetch），用于验证无 fetch 环境的报错
  await assert.rejects(fetchLatestRelease(null), /fetch/);
});
