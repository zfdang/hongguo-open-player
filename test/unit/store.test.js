const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Store = require('../../src/server/services/storeService').constructor;

test('store persists atomically, rejects invalid progress, and propagates write failures', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const item = { series_id: '123', position_sec: 12, episode_index: 2 };
  await store.updateProgress(item);
  await store.toggleFavorite(item);
  const reloaded = new Store(dir);
  assert.equal(reloaded.getSeriesProgress('123').position_sec, 12);
  assert.equal(reloaded.isFavorite('123'), true);
  assert.equal(reloaded.isFavorite('toString'), false);
  for (const bad of [{ series_id: '__proto__' }, { ...item, position_sec: -1 }, { ...item, duration_sec: Infinity }]) {
    assert.throws(() => store.updateProgress(bad));
  }
  const original = fs.readFileSync(store.dataFile, 'utf8');
  const rename = store.rename;
  store.rename = async () => { throw new Error('disk failed'); };
  await assert.rejects(store.updateProgress({ ...item, position_sec: 33 }), /disk failed/);
  store.rename = rename;
  assert.equal(store.getSeriesProgress('123').position_sec, 12);
  assert.equal(fs.readFileSync(store.dataFile, 'utf8'), original);
});

test('store serializes writes, retries Windows locks and recovers a corrupt primary from backup', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-backup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const originalRename = fs.promises.rename;
  let locks = 0;
  fs.promises.rename = async (...args) => {
    if (args[1] === store.dataFile && locks++ < 2) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return originalRename(...args);
  };
  t.after(() => { fs.promises.rename = originalRename; });
  await Promise.all([store.updateProgress({ series_id: '1' }), store.updateProgress({ series_id: '2' })]);
  assert.ok(locks >= 3);
  assert.equal(store.getHistory().length, 2);
  fs.writeFileSync(store.dataFile, '{broken');
  const recovered = new Store(dir);
  assert.equal(recovered.getHistory().length, 1);
  await recovered.updateProgress({ series_id: '3' });
  assert.equal(new Store(dir).getHistory().length, 2);
});

test('multiple store instances sharing dataDir do not overwrite each other history or favorites', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-multi-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Two instances started with empty directory (e.g. two server processes)
  const storeA = new Store(dir);
  const storeB = new Store(dir);

  // Store A writes progress for series 100
  await storeA.updateProgress({ series_id: '100', series_title: '剧目A', position_sec: 14 });

  // Store B toggles favorite for series 200
  await storeB.toggleFavorite({ series_id: '200', series_title: '剧目B' });

  // Verify that storeB did not overwrite storeA's history
  const storeC = new Store(dir);
  assert.equal(storeC.getSeriesProgress('100')?.position_sec, 14);
  assert.equal(storeC.isFavorite('200'), true);
  assert.equal(storeA.isFavorite('200'), true);
  assert.equal(storeB.getSeriesProgress('100')?.position_sec, 14);
});

test('search history is bounded, deduplicated, persistent and removable', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-search-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  await store.updateProgress({ series_id: '123', position_sec: 9 });
  for (let i = 0; i < 12; i++) await store.updateSearchHistory('add', `剧集${i}`);
  await store.updateSearchHistory('add', ' 剧集5 ');
  let reloaded = new Store(dir);
  assert.equal(reloaded.getSearchHistory().length, 10);
  assert.equal(reloaded.getSearchHistory()[0], '剧集5');
  assert.equal(reloaded.getSearchHistory().filter(x => x === '剧集5').length, 1);
  assert.equal(reloaded.getSeriesProgress('123').position_sec, 9);
  await reloaded.updateSearchHistory('remove', '剧集5');
  assert.ok(!reloaded.getSearchHistory().includes('剧集5'));
  await reloaded.updateSearchHistory('clear');
  assert.deepEqual(new Store(dir).getSearchHistory(), []);
  assert.throws(() => store.updateSearchHistory('add', '  '));
});

test('player preferences persist with existing data and reject invalid values', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-prefs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  await store.updateProgress({ series_id: '123', position_sec: 8 });
  await store.updatePreferences({ volume: 0, isMuted: true, danmakuEnabled: false, danmakuRows: 5, danmakuOpacity: 0.4, danmakuLikesPriority: true, playbackRate: '3.0', fitMode: 'cover' });
  await store.updatePreferences({ volume: 0.5 });
  const loaded = new Store(dir);
  assert.equal(loaded.getPreferences().volume, 0.5);
  assert.equal(loaded.getPreferences().danmakuEnabled, false);
  assert.equal(loaded.getPreferences().danmakuLikesPriority, true);
  assert.equal(loaded.getPreferences().fitMode, 'cover');
  assert.equal(loaded.getSeriesProgress('123').position_sec, 8);
  assert.throws(() => loaded.updatePreferences({ volume: 2 }));
  assert.throws(() => loaded.updatePreferences({ danmakuLikesPriority: 'not-a-bool' }));
  assert.throws(() => loaded.updatePreferences({ arbitrary: true }));
  assert.throws(() => loaded.updatePreferences({ playbackRate: '4.0' }));
  assert.equal(loaded.getPreferences().playbackRate, '3.0');
});

test('history and favorites normalize stored HEIC covers on read without mutating disk state', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-cover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const heic = 'https://p3-reading-sign.fqnovelpic.com/novel-pic/29fdd9359c5ebca2ad2f748464b054f9~tplv-81nmtwyey9-superreso-aifit:1200:0.heic?x-signature=AJTzWpgpw8MhZOqY%3D';
  const jpeg = 'https://p3-novel.byteimg.com/novel-pic/29fdd9359c5ebca2ad2f748464b054f9~tplv-shrink:640:0.image';

  // 写入时即规范化，避免历史/收藏落盘 HEIC。
  await store.updateProgress({ series_id: '1', cover: heic });
  await store.toggleFavorite({ series_id: '1', cover: heic });
  const persisted = JSON.parse(fs.readFileSync(store.dataFile, 'utf8'));
  assert.equal(persisted.history['1'].cover, jpeg);
  assert.equal(persisted.favorites['1'].cover, jpeg);

  // 读取兜底：手工塞入旧 HEIC 数据，读取时应返回 JPEG 且不污染内存/磁盘。
  store.state.history['2'] = { series_id: '2', series_title: '旧数据', cover: heic, updated_at: 2 };
  store.state.favorites['2'] = { series_id: '2', series_title: '旧数据', cover: heic, updated_at: 2 };
  assert.equal(store.getHistory().find(item => item.series_id === '2').cover, jpeg);
  assert.equal(store.getFavorites().find(item => item.series_id === '2').cover, jpeg);
  assert.equal(store.state.history['2'].cover, heic, '读取兜底不应改写内存中的原始记录');
  assert.equal(store.getSeriesProgress('2').cover, heic);
});

test('store quarantines fully corrupted data and backup, then keeps persisting', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-corrupt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataFile = path.join(dir, 'user_data.json');
  // 复现真实故障：主文件与备份都被写成全 0 字节。
  fs.writeFileSync(dataFile, Buffer.alloc(569, 0));
  fs.writeFileSync(`${dataFile}.bak`, Buffer.alloc(98, 0));

  const store = new Store(dir);
  assert.equal(store.getHistory().length, 0);
  assert.equal(store.quarantinedFiles.length, 2, '两个坏文件都应被隔离保留');
  assert.ok(store.quarantinedFiles.every(file => fs.existsSync(file)), '隔离文件应留在磁盘上供找回');

  await store.updateProgress({ series_id: '321', position_sec: 5 });
  assert.equal(store.getSeriesProgress('321').position_sec, 5);
  assert.equal(new Store(dir).getSeriesProgress('321').position_sec, 5);
  assert.equal(new Store(dir).quarantinedFiles.length, 0, '健康目录再次启动不应产生隔离');
});
