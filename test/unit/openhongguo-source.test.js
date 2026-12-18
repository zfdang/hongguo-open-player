const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const openhongguoSource = require('../../src/server/native/openhongguo-source');
const hongguo = require('../../src/server/native/hongguo');

test('isSafeHttpsMediaUrl allows public HTTPS URLs and blocks HTTP, loopback, and private hosts', () => {
  assert.equal(openhongguoSource.isSafeHttpsMediaUrl('https://v26-reading-videocdn302.qznovelvod.com/video.mp4'), true);
  assert.equal(openhongguoSource.isSafeHttpsMediaUrl('http://v26-reading-videocdn302.qznovelvod.com/video.mp4'), false);
  assert.equal(openhongguoSource.isSafeHttpsMediaUrl('https://127.0.0.1/video.mp4'), false);
  assert.equal(openhongguoSource.isSafeHttpsMediaUrl('https://10.0.0.1/video.mp4'), false);
  assert.equal(openhongguoSource.isSafeHttpsMediaUrl('not-a-url'), false);
});

test('selectStreams excludes DASH streams and unsafe URLs', () => {
  const streams = [
    {
      codec: 'h264',
      width: 1080,
      height: 1920,
      definition: '1080p',
      dash: true,
      url: 'https://v26-reading-videocdn302.qznovelvod.com/dash.mpd',
    },
    {
      codec: 'h264',
      width: 1080,
      height: 1920,
      definition: '1080p',
      url: 'http://v26-reading-videocdn302.qznovelvod.com/insecure.mp4',
    },
    {
      codec: 'h264',
      width: 1080,
      height: 1920,
      definition: '1080p',
      url: 'https://192.168.1.5/private.mp4',
    },
    {
      codec: 'bytevc1',
      width: 720,
      height: 1280,
      definition: '720p',
      url: 'https://v26-reading-videocdn302.qznovelvod.com/safe.mp4',
    },
  ];

  const selected = openhongguoSource.selectStreams(streams, 'auto', false, true);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].codec, 'hevc');
  assert.equal(selected[0].stream.url, 'https://v26-reading-videocdn302.qznovelvod.com/safe.mp4');
});

test('hongguo.fetchEpisodeList falls back directly to openhongguo when web HTML fails without calling legacy App API', async () => {
  const originalGet = axios.get;
  const originalPost = axios.post;
  let postCalls = 0;
  axios.get = async () => {
    throw new Error('web unavailable');
  };
  axios.post = async () => {
    postCalls++;
    throw new Error('legacy App API must not be called');
  };

  const openhongguoPath = require.resolve('../../src/server/native/openhongguo-source');
  const originalFallback = openhongguoSource.fetchOpenhongguoEpisodeList;
  let fallbackCalls = 0;
  require.cache[openhongguoPath].exports.fetchOpenhongguoEpisodeList = async (seriesId) => {
    fallbackCalls++;
    return {
      series_id: seriesId,
      series_title: '测试短剧',
      cover: 'https://p3-novel.byteimg.com/cover.jpg',
      total: 1,
      intro: '简介',
      tags: ['甜宠'],
      episode_label: '全1集',
      source: 'openhongguo',
      episodes: [
        {
          vid: '7700000000000000001',
          vid_index: 1,
          title: '第 1 集',
          series_id: seriesId,
          series_title: '测试短剧',
          cover: 'https://p3-novel.byteimg.com/cover.jpg',
        },
      ],
    };
  };

  try {
    const result = await hongguo.fetchEpisodeList('7700000000000000999', { force: true });
    assert.equal(postCalls, 0);
    assert.equal(fallbackCalls, 1);
    assert.equal(result.source, 'openhongguo');
    assert.equal(result.series_title, '测试短剧');
    assert.equal(result.episodes.length, 1);
  } finally {
    axios.get = originalGet;
    axios.post = originalPost;
    require.cache[openhongguoPath].exports.fetchOpenhongguoEpisodeList = originalFallback;
  }
});

function useClient(t, client) {
  openhongguoSource.resetStateForTest(client);
  t.after(() => openhongguoSource.resetStateForTest());
}

function sdkError(code) {
  return Object.assign(new Error(code), { code });
}

function playable() {
  return { playback: { streams: [{ codec: 'h264', width: 1080, height: 1920, url: 'https://qznovelvod.com/test.mp4' }] } };
}

const play = openhongguoSource.fetchOpenhongguoPlayUrl;

for (const retry of [false, true]) {
  test('anonymous cooldown expires after 60s ' + (retry ? 'on retry' : 'on first attempt'), async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    let calls = 0;
    const limitAt = retry ? 2 : 1;
    useClient(t, {
      resetDevice: async () => {},
      resolvePlayback: async () => {
        calls++;
        if (calls < limitAt) throw sdkError('DEVICE_REJECTED');
        if (calls === limitAt) throw sdkError('ANONYMOUS_LIMITED');
        return playable();
      },
    });
    await assert.rejects(play('101'), { code: 'ANONYMOUS_LIMITED' });
    now += 59999;
    await assert.rejects(play('102'), { code: 'ANONYMOUS_LIMITED' });
    assert.equal(calls, limitAt);
    now++;
    assert.equal((await play('102')).vid, '102');
    assert.equal(calls, limitAt + 1);
  });
}

test('concurrent device rejections share a reset and a failed reset can run again', async t => {
  let resets = 0;
  const seen = new Set();
  useClient(t, {
    resetDevice: async () => {
      resets++;
      if (resets === 1) throw new Error('reset failed');
    },
    resolvePlayback: async id => {
      if (seen.has(id)) return playable();
      seen.add(id);
      throw sdkError('DEVICE_REJECTED');
    },
  });
  await Promise.all([play('201'), play('202')]);
  assert.equal(resets, 1);
  await play('203');
  assert.equal(resets, 2);
});

test('aborting during device reset skips the retry and preserves the reason', async t => {
  const controller = new AbortController();
  let calls = 0;
  useClient(t, {
    resetDevice: async () => controller.abort(new Error('switch episode')),
    resolvePlayback: async () => { calls++; throw sdkError('DEVICE_REJECTED'); },
  });
  await assert.rejects(play('301', { signal: controller.signal }), err => err === controller.signal.reason);
  assert.equal(calls, 1);
});

test('foreground playback preempts a pending SDK fallback before its late rejection', { timeout: 3000 }, async t => {
  const app = require('../../src/server/native/app-source');
  const service = require('../../src/server/services/streamService');
  const queue = new service.constructor();
  const load = queue.loadBuffer.bind(queue);
  queue.loadBuffer = async (vid, ...args) => vid === '402' ? 'next' : load(vid, ...args);
  t.mock.method(app, 'requestJson', async url => url.includes('register')
    ? { code: 0, device_id_str: '999003', install_id_str: '888003' }
    : { code: 1 });
  let started, fail;
  const pending = new Promise((_, reject) => { fail = reject; });
  const ready = new Promise(resolve => { started = resolve; });
  let resets = 0;
  useClient(t, {
    resolvePlayback: () => { started(); return pending; },
    resetDevice: async () => { resets++; },
  });
  const prefetch = queue.getDecryptedBuffer('401', 'auto', { background: true });
  await ready;
  const rejected = assert.rejects(prefetch, /Prefetch superseded/);
  try {
    assert.equal(await queue.getDecryptedBuffer('402'), 'next');
    await rejected;
  } finally {
    fail(sdkError('DEVICE_REJECTED'));
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(resets, 0);
});

test('hongguo.fetchEpisodeList immediately falls back and enters cooldown when web returns opaque v1_ vids', async t => {
  const originalGet = axios.get;
  const openhongguoPath = require.resolve('../../src/server/native/openhongguo-source');
  const originalFallback = openhongguoSource.fetchOpenhongguoEpisodeList;
  hongguo.resetWebEpisodeCooldownForTest();
  t.after(() => {
    axios.get = originalGet;
    require.cache[openhongguoPath].exports.fetchOpenhongguoEpisodeList = originalFallback;
    hongguo.resetWebEpisodeCooldownForTest();
  });

  let webCalls = 0;
  let fallbackCalls = 0;
  const opaqueRouterHtml = `<script>window._ROUTER_DATA = ${JSON.stringify({
    loaderData: {
      'player_(series_id)/page': {
        isSuccess: true,
        series_id: '7700000000000000888',
        seriesDetail: {
          series_id: '7700000000000000888',
          series_name: '加密分集测试',
          vid_list: ['v1_abc123', 'v1_def456']
        }
      }
    }
  })};</script>`;

  axios.get = async () => {
    webCalls++;
    return { data: opaqueRouterHtml };
  };
  require.cache[openhongguoPath].exports.fetchOpenhongguoEpisodeList = async (seriesId) => {
    fallbackCalls++;
    return {
      series_id: seriesId,
      series_title: '加密分集测试',
      cover: 'https://p3-novel.byteimg.com/cover.jpg',
      total: 2,
      intro: '',
      tags: [],
      episode_label: '全2集',
      source: 'openhongguo',
      episodes: [
        { vid: '7700000000000000001', vid_index: 1, title: '第 1 集', series_id: seriesId, series_title: '加密分集测试', cover: '' },
        { vid: '7700000000000000002', vid_index: 2, title: '第 2 集', series_id: seriesId, series_title: '加密分集测试', cover: '' }
      ]
    };
  };

  const t0 = Date.now();
  const first = await hongguo.fetchEpisodeList('7700000000000000888', { force: true });
  const elapsedFirst = Date.now() - t0;
  assert.equal(first.source, 'openhongguo');
  assert.equal(webCalls, 2); // Only first race (/player + /detail), no 600ms hedge retries
  assert.equal(fallbackCalls, 1);
  assert.ok(elapsedFirst < 400, `expected immediate fallback without 600ms hedge wait, got ${elapsedFirst}ms`);

  // Second call hits cooldown and goes directly to openhongguo without hitting web
  const second = await hongguo.fetchEpisodeList('7700000000000000889', { force: true });
  assert.equal(second.source, 'openhongguo');
  assert.equal(webCalls, 2);
  assert.equal(fallbackCalls, 2);
});

function seriesDetail(id, title, count) {
  return { id, title, description: '测试简介', cover_url: 'https://p3-novel.byteimg.com/cover.jpg', right_text: `全${count}集`, subtitles: [] };
}
function episodePage(seriesId, from, count, hasMore = false, cursor = '') {
  const items = Array.from({ length: count }, (_, i) => ({
    id: `${seriesId}${String(from + i).padStart(3, '0')}`,
    series_id: seriesId,
    number: from + i,
    title: `第 ${from + i} 集`,
    cover_url: 'https://p3-novel.byteimg.com/ep.jpg',
  }));
  return { items, has_more: hasMore, cursor };
}

test('episode list uses getSeries + listEpisodes, not the broken getSeriesBatch', async t => {
  let batchCalls = 0;
  useClient(t, {
    resetDevice: async () => {},
    getSeriesBatch: async () => { batchCalls++; throw sdkError('ANONYMOUS_LIMITED'); },
    getSeries: async () => seriesDetail('7799000000000001', '新接口测试', 1),
    listEpisodes: async () => episodePage('7799000000000001', 1, 1),
  });
  const result = await openhongguoSource.fetchOpenhongguoEpisodeList('7799000000000001');
  assert.equal(result.source, 'openhongguo');
  assert.equal(result.episodes.length, 1);
  assert.equal(batchCalls, 0, 'getSeriesBatch must not be used');
});

test('episode list paginates until has_more is false', async t => {
  let pageCalls = 0;
  useClient(t, {
    resetDevice: async () => {},
    getSeries: async () => seriesDetail('7799000000000003', '分页测试', 2),
    listEpisodes: async (sid, opts) => {
      pageCalls++;
      return opts?.cursor
        ? episodePage(sid, 2, 1)
        : episodePage(sid, 1, 1, true, 'next-page');
    },
  });
  const result = await openhongguoSource.fetchOpenhongguoEpisodeList('7799000000000003');
  assert.equal(result.episodes.length, 2);
  assert.equal(pageCalls, 2, 'should follow cursor for all pages');
});

test('episode list retries once with a fresh device on ANONYMOUS_LIMITED', async t => {
  let calls = 0;
  let resets = 0;
  useClient(t, {
    resetDevice: async () => { resets++; },
    getSeries: async () => seriesDetail('7799000000000002', '换设备重试测试', 1),
    listEpisodes: async () => {
      calls++;
      if (calls === 1) throw sdkError('ANONYMOUS_LIMITED');
      return episodePage('7799000000000002', 1, 1);
    },
  });
  const result = await openhongguoSource.fetchOpenhongguoEpisodeList('7799000000000002');
  assert.equal(result.source, 'openhongguo');
  assert.equal(result.episodes.length, 1);
  assert.equal(calls, 2, 'should retry after device reset');
  assert.equal(resets, 1, 'should reset the anonymous device once');
});

test('episode list still throws ANONYMOUS_LIMITED when retry also returns empty', async t => {
  let resets = 0;
  useClient(t, {
    resetDevice: async () => { resets++; },
    getSeries: async () => seriesDetail('7799000000000004', '重试仍失败', 1),
    listEpisodes: async () => { throw sdkError('ANONYMOUS_LIMITED'); },
  });
  await assert.rejects(
    openhongguoSource.fetchOpenhongguoEpisodeList('7799000000000004'),
    { code: 'ANONYMOUS_LIMITED' }
  );
  assert.equal(resets, 1, 'should reset exactly once, not loop');
});
