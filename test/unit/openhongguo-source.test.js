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
