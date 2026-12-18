const { test } = require('node:test');
const assert = require('node:assert/strict');
const appSource = require('../../src/server/native/app-source');
const { getPlaybackDevice } = require('../../src/server/native/playback-device');

function mockEntry(vid) {
  return {
    video_model: JSON.stringify({
      video_list: [
        {
          definition: '1080p',
          quality: '1080p',
          vtype: 'mp4',
          codec_type: 'bytevc1',
          main_url: `https://qznovelvod.com/video_${vid}.mp4`,
          size: 1000,
          vwidth: 1080,
          vheight: 1920,
          encrypt_info: { encrypt: false }
        }
      ]
    })
  };
}

test('accepts absent encryption metadata but rejects declared encryption without a key', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  const model = JSON.parse(mockEntry('30002').video_model);
  delete model.video_list[0].encrypt_info;
  appSource.requestJson = async url => url.includes('register')
    ? { code: 0, device_id_str: '999', install_id_str: '888' }
    : { code: 0, data: { '30002': { video_model: JSON.stringify(model) } } };
  try {
    const result = await appSource.fetchAppPlayUrl('30002');
    assert.equal(result.codec, 'hevc');
    assert.equal(result.contentKey, null);
    for (const encrypt_info of [{ encrypt: true }, {}]) {
      model.video_list[0].encrypt_info = encrypt_info;
      await assert.rejects(appSource.fetchAppPlayUrl('30002', { refresh: true }), { code: 'INVALID_RESPONSE' });
    }
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});


test('reports ByteVC2 only when no compatible source is available', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  const entry = mockEntry('30001');
  const model = JSON.parse(entry.video_model);
  model.video_duration = 46.069;
  const compatible = model.video_list[0];
  compatible.vwidth = 640;
  compatible.vheight = 360;
  const bytevc2 = { ...compatible, codec_type: undefined, video_meta: { codec_type: 'bytevc2' } };
  model.video_list = [bytevc2];
  let requests = 0;
  appSource.requestJson = async url => {
    if (url.includes('register')) return { code: 0, device_id_str: '999', install_id_str: '888' };
    requests++;
    return { code: 0, data: { '30001': { video_model: JSON.stringify(model) } } };
  };
  try {
    await assert.rejects(appSource.fetchAppPlayUrl('30001'), { code: 'UNSUPPORTED_BYTEVC2', message: /ByteVC2/ });
    await assert.rejects(appSource.fetchAppPlayUrl('30001'), { code: 'UNSUPPORTED_BYTEVC2' });
    assert.equal(requests, 1, 'repeated probes reuse the unsupported model');
    const bvc = await appSource.fetchAppPlayUrl('30001', { allowBytevc2: true });
    assert.equal(bvc.codec, 'bytevc2');
    assert.equal(bvc.duration, 46.069);
    assert.equal(requests, 1);
    model.video_list.push(compatible);
    const result = await appSource.fetchAppPlayUrl('30001', { refresh: true, allowBytevc2: true });
    assert.equal(result.codec, 'hevc');
    assert.ok(result.variants.every(variant => variant.codec === 'hevc'));
    await assert.rejects(appSource.fetchAppPlayUrl('30001', { refresh: true, quality: '1080p' }), /满足 1080p/);
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});


// GET vector from jackotom/hongguo-drama f0d766e, playback-signature.test.cjs
// (N3urda/hongguoTV 7444bb01, PlayerSignTest.kt, GPL-3.0-only).
test('playback signature matches the fixed GET request vector', () => {
  const { signPlayer } = require('../../src/server/native/playback-signature');
  const headers = signPlayer({
    query: 'aid=1967&device_id=test_device_id&iid=456&version_name=6.5.1.32',
    ts: 1700000000, randField: 420072733, ladonRandom: Buffer.from('01020304', 'hex'),
  });
  assert.equal(headers['x-ladon'], 'AQIDBKM7Y7bWnOIUXmTybD6/MpGbuge4sBwUJsyHVivhtMsH');
  assert.equal(headers['x-argus'], '8oHu8LnZm0OtJJIaSr1427D+yeH70h5aZTVjoSW7MfFi/hk1LhjTqsEEWYpwcHfK4/2SXuJxTtopRcPeHzVpeFpUD4B4yxEG7REejpCZ1OqeAaLsw/lMebwUjUHrUjnAZCKq0QyimnwdiTiYIsH3GfiK/xlPcFcARqwX7RkI1qnnWUgiJVDEacSm8yhBat6MvDVOa7+U2MgcLu7Q26pFzX8VX5F+ryP76ETs1nRGLmlhHkwyiKb6CETstvGQnJgocgZBNNvlHD2/P+4LWjFMvhNK');
});

test('fetchAppPlayUrl uses GET video_tab player signing and caches returned models in entryCache', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  const requests = [];

  appSource.requestJson = async (url, options) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999', install_id_str: '888' };
    }
    assert.equal(options.method, 'GET');
    const parsed = new URL(url);
    assert.equal(parsed.pathname, '/reading/bookapi/video_tab/multi_video_model/v1/');
    assert.equal(parsed.searchParams.get('aid'), '8662');
    assert.equal(parsed.searchParams.get('version_name'), '7.4.3.32');
    assert.equal(parsed.searchParams.get('version_code'), '74332');
    assert.equal(parsed.searchParams.get('device_type'), 'PGT-AN10');
    assert.equal(parsed.searchParams.get('video_id'), '10001');
    const ts = parsed.searchParams.get('ts');
    assert.match(ts, /^\d{10}$/);
    assert.equal(Math.floor(Number(parsed.searchParams.get('_rticket')) / 1000), Number(ts));
    assert.equal(options.headers['x-khronos'], ts);
    assert.equal(options.headers['x-ss-req-ticket'], String(Number(ts) * 1000));
    assert.ok(options.headers['x-argus']);
    assert.ok(options.headers['x-ladon']);
    assert.equal(options.headers['x-ss-stub'], undefined);
    assert.equal(options.headers['x-medusa'], undefined);
    assert.equal(options.headers['x-helios'], undefined);
    requests.push({ url });
    return {
      code: 0,
      data: {
        video_model_data: {
          '10001': mockEntry('10001'),
        }
      }
    };
  };

  try {
    const play1 = await appSource.fetchAppPlayUrl('10001');
    assert.equal(play1.url, 'https://qznovelvod.com/video_10001.mp4');
    assert.equal(requests.length, 1);

    // Calling again for 10001 should hit entryCache directly without network request
    const play2 = await appSource.fetchAppPlayUrl('10001');
    assert.equal(play2.url, 'https://qznovelvod.com/video_10001.mp4');
    assert.equal(requests.length, 1, 'Should hit entryCache, no new network request');

    // Calling clearEntryCache for 10001 should evict it
    appSource.clearEntryCache('10001');
    await appSource.fetchAppPlayUrl('10001');
    assert.equal(requests.length, 2, 'Should make request after cache eviction');

    // Calling with refresh=true should bypass cache
    await appSource.fetchAppPlayUrl('10001', { refresh: true });
    assert.equal(requests.length, 3, 'refresh=true should bypass entryCache');
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});


test('fetchAppPlayUrl retries on EMPTY_RESPONSE from upstream API', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  let calls = 0;

  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999', install_id_str: '888' };
    }
    calls++;
    if (calls === 1) {
      throw Object.assign(new Error('App upstream returned empty response'), { code: 'EMPTY_RESPONSE' });
    }
    return {
      code: 0,
      data: {
        '20001': mockEntry('20001')
      }
    };
  };

  try {
    const play = await appSource.fetchAppPlayUrl('20001');
    assert.equal(play.url, 'https://qznovelvod.com/video_20001.mp4');
    assert.equal(calls, 2);
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});


test('fetchAppPlayUrl falls back across video_tab cluster hosts with the same device', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  const urls = [];

  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999', install_id_str: '888' };
    }
    urls.push(url);
    if (urls.length <= 2) {
      throw Object.assign(new Error('App upstream returned empty response'), { code: 'EMPTY_RESPONSE' });
    }
    return {
      code: 0,
      data: {
        '20002': mockEntry('20002')
      }
    };
  };

  try {
    const play = await appSource.fetchAppPlayUrl('20002');
    assert.equal(play.url, 'https://qznovelvod.com/video_20002.mp4');
    assert.equal(urls.length, 3);
    assert.ok(urls[0].includes('api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/'));
    assert.ok(urls[1].includes('api5-normal-hl.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/'));
    assert.ok(urls[2].includes('api5-normal-lf.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/'));
    assert.ok(urls[2].includes('device_id=999'), 'Fallback request should use the same active device');
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});


test('fetchAppPlayUrl selects highest resolution when multiple streams of different definitions exist', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  const entry = {
    video_model: JSON.stringify({
      video_list: [
        {
          definition: '720p',
          vtype: 'mp4',
          codec_type: 'h264',
          main_url: 'https://qznovelvod.com/video_720.mp4',
          vwidth: 720,
          vheight: 1280,
          encrypt_info: { encrypt: false }
        },
        {
          definition: '1080p',
          vtype: 'mp4',
          codec_type: 'bytevc1',
          main_url: 'https://qznovelvod.com/video_1080.mp4',
          vwidth: 1080,
          vheight: 1920,
          encrypt_info: { encrypt: false }
        },
        {
          definition: '540p',
          vtype: 'mp4',
          codec_type: 'h264',
          main_url: 'https://qznovelvod.com/video_540.mp4',
          vwidth: 540,
          vheight: 960,
          encrypt_info: { encrypt: false }
        }
      ]
    })
  };

  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999', install_id_str: '888' };
    }
    return { code: 0, data: { '40001': entry } };
  };

  try {
    const play = await appSource.fetchAppPlayUrl('40001', { quality: 'auto' });
    assert.equal(play.quality, '1080p');
    assert.equal(play.url, 'https://qznovelvod.com/video_1080.mp4');
    assert.equal(play.codec, 'hevc');
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});


test('fetchAppPlayUrl falls back from HEVC to H.264, ByteVC2, or HEVC transcode when allowHevc is false', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  const model = {
    video_duration: 60,
    video_list: [
      {
        definition: '1080p',
        vtype: 'mp4',
        codec_type: 'bytevc1',
        main_url: 'https://qznovelvod.com/video_1080_hevc.mp4',
        vwidth: 1080,
        vheight: 1920,
        encrypt_info: { encrypt: false }
      },
      {
        definition: '720p',
        vtype: 'mp4',
        codec_type: 'h264',
        main_url: 'https://qznovelvod.com/video_720_h264.mp4',
        vwidth: 720,
        vheight: 1280,
        encrypt_info: { encrypt: false }
      },
      {
        definition: '720p',
        vtype: 'mp4',
        codec_type: 'bytevc2',
        main_url: 'https://qznovelvod.com/video_720_bvc2.mp4',
        vwidth: 720,
        vheight: 1280,
        encrypt_info: { encrypt: false }
      }
    ]
  };
  appSource.requestJson = async (url) => url.includes('register')
    ? { code: 0, device_id_str: '999', install_id_str: '888' }
    : { code: 0, data: { '40002': { video_model: JSON.stringify(model) } } };

  try {
    // H.264 is preferred directly over HEVC and ByteVC2 when allowHevc=false
    const h264 = await appSource.fetchAppPlayUrl('40002', { allowBytevc2: true, allowHevc: false });
    assert.equal(h264.codec, 'h264');
    assert.equal(h264.url, 'https://qznovelvod.com/video_720_h264.mp4');

    // When no H.264 exists, ByteVC2 is preferred over HEVC when allowHevc=false
    model.video_list = model.video_list.filter(item => item.codec_type !== 'h264');
    const bvc2 = await appSource.fetchAppPlayUrl('40002', { refresh: true, allowBytevc2: true, allowHevc: false });
    assert.equal(bvc2.codec, 'bytevc2');
    assert.equal(bvc2.url, 'https://qznovelvod.com/video_720_bvc2.mp4');

    // When only HEVC exists, UNSUPPORTED_HEVC is thrown unless allowHevcTranscode is true
    model.video_list = model.video_list.filter(item => item.codec_type === 'bytevc1');
    await assert.rejects(
      appSource.fetchAppPlayUrl('40002', { refresh: true, allowBytevc2: true, allowHevc: false, allowHevcTranscode: false }),
      { code: 'UNSUPPORTED_HEVC' }
    );
    const hevcTranscode = await appSource.fetchAppPlayUrl('40002', { allowBytevc2: true, allowHevc: false, allowHevcTranscode: true });
    assert.equal(hevcTranscode.codec, 'hevc');
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});



test('fetchAppPlayUrl remembers working video_tab cluster per device', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  const urls = [];
  let currentVid = '40003';

  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999', install_id_str: '888' };
    }
    urls.push(url);
    if (url.includes('api5-normal-lf.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/')) {
      return { code: 0, data: { [currentVid]: mockEntry(currentVid) } };
    }
    throw Object.assign(new Error('App upstream returned empty response'), { code: 'EMPTY_RESPONSE' });
  };

  try {
    const first = await appSource.fetchAppPlayUrl('40003');
    assert.equal(first.url, 'https://qznovelvod.com/video_40003.mp4');
    assert.equal(urls.length, 3);
    assert.ok(urls[2].includes('api5-normal-lf.fqnovel.com'));

    // Next episode for same device should prioritize the sticky working cluster first
    urls.length = 0;
    currentVid = '40004';
    const second = await appSource.fetchAppPlayUrl('40004');
    assert.equal(second.url, 'https://qznovelvod.com/video_40004.mp4');
    assert.equal(urls.length, 1);
    assert.ok(urls[0].includes('api5-normal-lf.fqnovel.com'));
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});

test('fetchAppPlayUrl deduplicates concurrent in-flight requests for the same vid', async () => {
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  let upstreamCalls = 0;
  let releaseUpstream;
  const gate = new Promise(resolve => { releaseUpstream = resolve; });

  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999', install_id_str: '888' };
    }
    upstreamCalls++;
    await gate;
    return { code: 0, data: { '40006': mockEntry('40006') } };
  };

  try {
    const controller1 = new AbortController();
    const p1 = appSource.fetchAppPlayUrl('40006', { signal: controller1.signal });
    const p2 = appSource.fetchAppPlayUrl('40006', { quality: 'auto' });

    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(upstreamCalls, 1, 'Concurrent calls for the same vid should share a single upstream request');

    // Aborting one caller must not cancel the shared upstream request for the other caller
    controller1.abort(new Error('caller 1 aborted'));
    await assert.rejects(p1, /caller 1 aborted/);

    releaseUpstream();
    const res2 = await p2;
    assert.equal(res2.url, 'https://qznovelvod.com/video_40006.mp4');
    assert.equal(upstreamCalls, 1);
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
  }
});

test('fetchAppPlayUrl retries once after brief sync delay when a freshly registered device fails all clusters with EMPTY_RESPONSE', async () => {
  const { getPlaybackDevice } = require('../../src/server/native/playback-device');
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  getPlaybackDevice.reset();
  let playCalls = 0;

  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999001', install_id_str: '888001' };
    }
    playCalls++;
    // First 3 calls cover the 3 video_tab hosts; succeed on the 4th call (post-sync retry)
    if (playCalls <= 3) {
      throw Object.assign(new Error('App upstream returned empty response'), { code: 'EMPTY_RESPONSE' });
    }
    return {
      code: 0,
      data: { '40007': mockEntry('40007') }
    };
  };

  try {
    const play = await appSource.fetchAppPlayUrl('40007');
    assert.equal(play.url, 'https://qznovelvod.com/video_40007.mp4');
    assert.equal(playCalls, 4);
  } finally {
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
    getPlaybackDevice.reset();
  }
});

test('fetchAppPlayUrl enters RATE_LIMIT_COOLDOWN cleanly when all video_tab hosts return EMPTY_RESPONSE', async () => {
  const { getPlaybackDevice } = require('../../src/server/native/playback-device');
  const openhongguoSource = require('../../src/server/native/openhongguo-source');
  const originalOpenhongguoPlay = openhongguoSource.fetchOpenhongguoPlayUrl;
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  getPlaybackDevice.reset();

  let playCalls = 0;
  openhongguoSource.fetchOpenhongguoPlayUrl = async () => {
    throw Object.assign(new Error('openhongguo fallback failed'), { code: 'ANONYMOUS_LIMITED' });
  };
  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999002', install_id_str: '888002' };
    }
    playCalls++;
    throw Object.assign(new Error('App upstream returned empty response'), { code: 'EMPTY_RESPONSE' });
  };

  try {
    await assert.rejects(
      appSource.fetchAppPlayUrl('40008', { autoRotate: false }),
      err => err.code === 'RATE_LIMIT_COOLDOWN' && err.status === 503
    );
    const callsAfterCooldown = playCalls;
    // Subsequent call during cooldown should fail fast without making upstream requests
    await assert.rejects(
      appSource.fetchAppPlayUrl('40009', { autoRotate: false }),
      err => err.code === 'RATE_LIMIT_COOLDOWN' && err.status === 503
    );
    assert.equal(playCalls, callsAfterCooldown);
  } finally {
    openhongguoSource.fetchOpenhongguoPlayUrl = originalOpenhongguoPlay;
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
    getPlaybackDevice.reset();
  }
});

test('fetchAppPlayUrl does not invoke openhongguo fallback on request cancellation and isolates subsequent callers', async () => {
  const { getPlaybackDevice } = require('../../src/server/native/playback-device');
  const openhongguoSource = require('../../src/server/native/openhongguo-source');
  const originalOpenhongguoPlay = openhongguoSource.fetchOpenhongguoPlayUrl;
  const originalRequest = appSource.requestJson;
  appSource.clearEntryCache();
  getPlaybackDevice.reset();

  let fallbackCalls = 0;
  openhongguoSource.fetchOpenhongguoPlayUrl = async () => {
    fallbackCalls++;
    throw new Error('openhongguo fallback should not run on abort');
  };

  let requestSeq = 0;
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      return { code: 0, device_id_str: '999003', install_id_str: '888003' };
    }
    const seq = ++requestSeq;
    if (seq === 1) {
      await firstGate;
      throw Object.assign(new Error('Request aborted'), { code: 'ERR_CANCELED' });
    }
    return { code: 0, data: { '40010': mockEntry('40010') } };
  };

  try {
    const controller = new AbortController();
    const p1 = appSource.fetchAppPlayUrl('40010', { signal: controller.signal });
    await new Promise(resolve => setTimeout(resolve, 10));

    // Caller 1 aborts; a back-to-back Caller 2 must get a fresh upstream request rather than Caller 1's abort
    controller.abort(new DOMException('The operation was aborted', 'AbortError'));
    const p2 = appSource.fetchAppPlayUrl('40010');
    releaseFirst();

    await assert.rejects(p1, err => err?.name === 'AbortError');
    const play2 = await p2;
    assert.equal(play2.url, 'https://qznovelvod.com/video_40010.mp4');
    assert.equal(requestSeq, 2);
    assert.equal(fallbackCalls, 0);

    // Direct ERR_CANCELED without caller signal also must not invoke openhongguo fallback
    requestSeq = 0;
    appSource.clearEntryCache();
    appSource.requestJson = async (url) => {
      if (url.includes('register')) {
        return { code: 0, device_id_str: '999003', install_id_str: '888003' };
      }
      requestSeq++;
      throw Object.assign(new Error('Canceled internally'), { code: 'ERR_CANCELED' });
    };
    await assert.rejects(appSource.fetchAppPlayUrl('40011'), { code: 'ERR_CANCELED' });
    assert.equal(requestSeq, 1);
    const reason = new Error('already canceled');
    await assert.rejects(appSource.fetchAppPlayUrl('40012', { signal: AbortSignal.abort(reason) }), err => err === reason);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requestSeq, 1);
    assert.equal(fallbackCalls, 0);
  } finally {
    openhongguoSource.fetchOpenhongguoPlayUrl = originalOpenhongguoPlay;
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
    getPlaybackDevice.reset();
  }
});
function mockDetailResponse(seriesId) {
  return {
    code: 0,
    data: {
      video_data: {
        series_id: seriesId,
        series_title: '测试短剧',
        series_cover: 'https://img.example.com/cover.jpg',
        episode_cnt: 2,
        video_list: [
          { vid: '7711111111111111001', vid_index: 1, title: '第1集', series_id: seriesId },
          { vid: '7711111111111111002', vid_index: 2, title: '第2集', series_id: seriesId },
        ],
      },
    },
  };
}

test('fetchAppEpisodeList parses video_detail with signed POST and guarded large ids', async () => {
  const originalRequest = appSource.requestJson;
  const detailCalls = [];
  appSource.requestJson = async (url, options) => {
    if (url.includes('device_register')) {
      return { code: 0, device_id: '700000000000000001', install_id: '700000000000000002', cdid: '00000000-0000-4000-8000-000000000001' };
    }
    detailCalls.push({ url, options });
    return mockDetailResponse('7711111111111111000');
  };
  try {
    const result = await appSource.fetchAppEpisodeList('7711111111111111000', { deadline: Date.now() + 5000 });
    assert.equal(result.source, 'app');
    assert.equal(result.series_title, '测试短剧');
    assert.equal(result.episodes.length, 2);
    assert.equal(result.episodes[0].vid, '7711111111111111001');
    assert.equal(result.episodes[1].vid_index, 2);
    assert.equal(detailCalls.length, 1);
    assert.ok(detailCalls[0].url.includes('/novel/player/video_detail/v1/'));
    assert.equal(detailCalls[0].options.method, 'POST');
    assert.equal(detailCalls[0].options.headers['Content-Encoding'], 'gzip');
    assert.ok(detailCalls[0].options.headers['x-medusa']);
    assert.deepEqual(detailCalls[0].options.jsonGuardKeys, ['series_id', 'vid']);
  } finally {
    appSource.requestJson = originalRequest;
    getPlaybackDevice.reset();
  }
});

test('fetchAppEpisodeList retries once on EMPTY_RESPONSE', async () => {
  const originalRequest = appSource.requestJson;
  let detailCalls = 0;
  appSource.requestJson = async (url) => {
    if (url.includes('device_register')) {
      return { code: 0, device_id: '700000000000000003', install_id: '700000000000000004', cdid: '00000000-0000-4000-8000-000000000002' };
    }
    detailCalls += 1;
    if (detailCalls === 1) throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
    return mockDetailResponse('7711111111111111000');
  };
  try {
    const result = await appSource.fetchAppEpisodeList('7711111111111111000', { deadline: Date.now() + 5000 });
    assert.equal(result.episodes.length, 2);
    assert.equal(detailCalls, 2);
  } finally {
    appSource.requestJson = originalRequest;
    getPlaybackDevice.reset();
  }
});

test('fetchAppEpisodeList rejects mismatched series and incomplete episode lists', async () => {
  const originalRequest = appSource.requestJson;
  appSource.requestJson = async (url) => {
    if (url.includes('device_register')) {
      return { code: 0, device_id: '700000000000000005', install_id: '700000000000000006', cdid: '00000000-0000-4000-8000-000000000003' };
    }
    return mockDetailResponse('7711111111111111999');
  };
  try {
    await assert.rejects(
      appSource.fetchAppEpisodeList('7711111111111111000', { deadline: Date.now() + 5000 }),
      error => error.code === 'INVALID_RESPONSE'
    );
  } finally {
    appSource.requestJson = originalRequest;
    getPlaybackDevice.reset();
  }
});

test('fetchAppPlayUrl auto-rotates the limited device before falling back to openhongguo', async () => {
  const { getPlaybackDevice } = require('../../src/server/native/playback-device');
  const openhongguoSource = require('../../src/server/native/openhongguo-source');
  const originalRequest = appSource.requestJson;
  const originalOpenhongguoPlay = openhongguoSource.fetchOpenhongguoPlayUrl;
  appSource.resetAutoRotateStateForTest();
  appSource.clearEntryCache();
  getPlaybackDevice.reset();
  let identitySeq = 0;
  let playCalls = 0;
  let openCalls = 0;
  openhongguoSource.fetchOpenhongguoPlayUrl = async () => { openCalls++; throw new Error('should not be called'); };
  appSource.requestJson = async (url) => {
    if (url.includes('register')) {
      identitySeq++;
      return { code: 0, device_id_str: String(900000 + identitySeq), install_id_str: String(800000 + identitySeq) };
    }
    playCalls++;
    if (playCalls <= 3) throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
    return { code: 0, data: { '50001': { video_model: mockEntry('50001').video_model } } };
  };
  try {
    const result = await appSource.fetchAppPlayUrl('50001');
    assert.ok(result.url);
    assert.equal(openCalls, 0);
    assert.ok(playCalls > 3, 'expected a retry with a fresh device');
  } finally {
    openhongguoSource.fetchOpenhongguoPlayUrl = originalOpenhongguoPlay;
    appSource.requestJson = originalRequest;
    appSource.clearEntryCache();
    getPlaybackDevice.reset();
    appSource.resetAutoRotateStateForTest();
  }
});
