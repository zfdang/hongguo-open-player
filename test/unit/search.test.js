const { test } = require('node:test');
const assert = require('node:assert/strict');
const web = require('../../src/server/native/hongguo-search');
const app = require('../../src/server/native/hongguo-app-search');
const Service = require('../../src/server/services/dramaService').constructor;

function webDrama(id, title, metadata = {}) {
  return { name: title, video_data: { series_id: id, series_title: title, ...metadata } };
}

test('website search removes unrelated recommendations but keeps title, cast and genre matches', () => {
  const payload = { searchList: [
    webDrama('123456', '离婚以后'),
    webDrama('123457', '一生相伴', { series_intro: '离婚后的故事' }),
    webDrama('123458', '都市生活', { category_list: [{ name: '离婚' }] }),
    webDrama('123459', '重逢', { celebrities: [{ nickname: '离婚' }] }),
    webDrama('123460', '无关的推荐'),
  ], totalCount: 30, pageNum: 2, hasMore: true };
  const result = web.parseSearchResponse(payload, { keyword: '离婚' });
  assert.deepEqual(result.results.map(item => item.series_id), ['123456', '123457', '123458', '123459']);
  assert.equal(result.page, 2);
  assert.equal(result.hasMore, true);
});

test('unmatched recommendations produce a cached empty search without triggering App fallback', async t => {
  const originalWeb = web.searchHongguo, originalApp = app.searchApp;
  t.after(() => { web.searchHongguo = originalWeb; app.searchApp = originalApp; web.clearSearchCache(); });
  let requests = 0, appCalls = 0;
  const options = { retries: 0, request: async () => {
    requests++;
    return { searchList: [webDrama('123456', '无关推荐')], pageNum: 1, totalCount: '183', hasMore: true };
  } };
  web.clearSearchCache();
  web.searchHongguo = (keyword, pageOptions) => originalWeb(keyword, { ...options, ...pageOptions });
  app.searchApp = async () => { appCalls++; throw new Error('must not replace empty results'); };
  const service = new Service();
  for (let i = 0; i < 2; i++) {
    const result = await service.search('zzzxqv987654321');
    assert.deepEqual(result.results, []);
    assert.equal(result.total, 0);
    assert.equal(result.hasMore, false);
    assert.equal(result.error, undefined);
  }
  assert.equal(requests, 1);
  assert.equal(appCalls, 0);
});

test('unrecognizable website entries remain format failures rather than no-match results', () => {
  assert.throws(() => web.parseSearchResponse({ searchList: [{ unknown: true }] }, { keyword: '离婚' }),
    error => error.kind === 'format' && error.fallback === true);
});

test('App search fallback also suppresses unrelated recommendations', () => {
  const payload = { search_tabs: [{ tab_type: 11, has_more: true, data: [
    { video_data: [{ series_id: '123456', title: '重逢', celebrities: [{ nickname: '代高政' }] }] },
    { video_data: [{ series_id: '123457', title: '无关推荐' }] },
  ] }] };
  const matched = app.parseSearchPayload(payload, { keyword: '代高政' });
  assert.deepEqual(matched.results.map(item => item.series_id), ['123456']);
  assert.equal(matched.hasMore, true);
  const empty = app.parseSearchPayload(payload, { keyword: 'zzzxqv987654321', page: 2 });
  assert.deepEqual(empty.results, []);
  assert.equal(empty.page, 2);
  assert.equal(empty.hasMore, false);
  assert.equal(empty.nextPage, null);
});

test('search relevance normalizes width and case and does not match unrelated IDs or URLs', () => {
  const payload = { searchList: [webDrama('123456', 'ＡＩ 都市故事', {
    series_cover: 'https://example.com/zzzxqv987654321', category_list: [{ name: '爱情' }],
  })] };
  assert.equal(web.parseSearchResponse(payload, { keyword: 'ai 爱情' }).results.length, 1);
  assert.equal(web.parseSearchResponse(payload, { keyword: '123456' }).results.length, 0);
  assert.equal(web.parseSearchResponse(payload, { keyword: 'zzzxqv987654321' }).results.length, 0);
});

test('search forwards page options and preserves App pagination cursor', async t => {
  const originalWeb = web.searchHongguo, originalApp = app.searchApp;
  t.after(() => { web.searchHongguo = originalWeb; app.searchApp = originalApp; });
  const service = new Service();
  web.searchHongguo = async (_, options) => ({ success: true, results: [], page: options.page });
  assert.equal((await service.search('离婚', 3)).page, 3);
  web.searchHongguo = async () => { throw new Error('offline'); };
  const cursor = { search_id: 'abc', next_offset: 20 };
  app.searchApp = async (_, options) => {
    if (options.page === 2) assert.deepEqual(options.cursor, cursor);
    return { results: [{ series_id: '1' }], page: options.page, hasMore: true, cursor };
  };
  assert.equal((await service.search('离婚', 1)).page, 1);
  assert.equal((await service.search('离婚', 2)).page, 2);
  await assert.rejects(service.search(['bad']), /搜索词/);
  await assert.rejects(service.search('离婚', -1), /页码/);
});

test('catalog preserves terminal empty pages and never substitutes another category', async t => {
  const catalog = require('../../src/server/native/hongguo-app-catalog');
  const original = catalog.browseList;
  t.after(() => { catalog.browseList = original; });
  const service = new Service();
  catalog.browseList = async () => ({ success: true, results: [], page: 2, hasMore: false });
  assert.equal((await service.catalog({ page: 2, category: 'comic-drama' })).page, 2);
  catalog.browseList = async () => ({ success: false, error: 'upstream unavailable' });
  await assert.rejects(service.catalog({ category: 'comic-drama' }), /所选分类/);
});

test('App search extracts nested lynx_data seasons, skips unplayable albums, and matches alias_name', () => {
  const payload = {
    search_tabs: [{
      tab_type: 11,
      has_more: true,
      next_offset: 6,
      search_id: 'sid-1',
      data: [
        {
          video_data: [{ series_id: '100001', title: '持械入宋', episode_cnt: 100, content_type: 1004 }],
          search_high_light: { title: { text: '持械入宋' }, alias_name: { text: '持械入宋：第一季' } }
        },
        {
          cell_name: '系列剧',
          lynx_data: JSON.stringify({
            cell_data: [
              { video_data: [{ series_id: '100002', title: '持械入宋：第二季', episode_cnt: 100, content_type: 1004 }] },
              { video_data: [{ series_id: '100003', title: '持械入宋：第三季', episode_cnt: 100, content_type: 1004 }] },
              { video_data: [{ series_id: '100001', title: '持械入宋', episode_cnt: 100, content_type: 1004 }] }
            ]
          })
        },
        {
          video_data: [{ series_id: '100004', title: '持械入宋', vid: '', content_type: 1003, album_info: { episode_cnt: 32 } }]
        },
        {
          cell_name: '其他版本',
          lynx_data: JSON.stringify({
            cell_data: [
              { video_data: [{ series_id: '100005', title: '山河版本', alias_name: '持械入宋前传', episode_cnt: 80, content_type: 1004 }] }
            ]
          })
        }
      ]
    }]
  };

  const parsed = app.parseSearchPayload(payload, { page: 1, keyword: '持械入宋' });
  assert.deepEqual(parsed.results.map(r => r.series_id), ['100001', '100002', '100003', '100005']);
  assert.equal(parsed.hasMore, true);
});

test('App and Web search stop pagination at upstream recommendation tail', () => {
  const unmatchedCells = Array.from({ length: 10 }, (_, idx) => ({
    video_data: [{ series_id: String(200010 + idx), title: `无关推荐${idx}`, content_type: 1004 }]
  }));
  const appTail = app.parseSearchPayload({
    search_tabs: [{
      tab_type: 11,
      has_more: true,
      data: [
        { video_data: [{ series_id: '200001', title: '持械入宋：第十一季', content_type: 1001 }] },
        ...unmatchedCells
      ]
    }]
  }, { page: 2, keyword: '持械入宋' });
  assert.equal(appTail.results.length, 1);
  assert.equal(appTail.hasMore, false);
  assert.equal(appTail.nextPage, null);

  const webTail = web.parseSearchResponse({
    searchList: [
      webDrama('300001', '持械入宋'),
      ...Array.from({ length: 9 }, (_, idx) => webDrama(String(300010 + idx), `无关推荐${idx}`))
    ],
    totalCount: 100,
    pageNum: 2,
    hasMore: true
  }, { keyword: '持械入宋' });
  assert.equal(webTail.results.length, 1);
  assert.equal(webTail.hasMore, false);
});

test('App search performs bounded 1-step lookahead on short page 1 and handles lookahead failures', async t => {
  const playbackDevice = require('../../src/server/native/playback-device');
  const origGetDevice = playbackDevice.getPlaybackDevice;
  playbackDevice.getPlaybackDevice = async () => ({
    device_id: '123456789012345',
    iid: '234567890123456',
    cdid: '11111111-1111-4111-8111-111111111111'
  });
  t.after(() => { playbackDevice.getPlaybackDevice = origGetDevice; });

  const page1Payload = {
    search_tabs: [{
      tab_type: 11,
      has_more: true,
      next_offset: 6,
      search_id: 's1',
      data: [
        { video_data: [{ series_id: '100001', title: '持械入宋', episode_cnt: 100, content_type: 1004 }] },
        {
          cell_name: '系列剧',
          lynx_data: JSON.stringify({
            cell_data: [
              { video_data: [{ series_id: '100002', title: '持械入宋：第二季', episode_cnt: 100, content_type: 1004 }] }
            ]
          })
        }
      ]
    }]
  };

  const page2TailPayload = {
    search_tabs: [{
      tab_type: 11,
      has_more: true,
      next_offset: 26,
      search_id: 's1',
      data: [
        { video_data: [{ series_id: '100003', title: '持械入宋：第十一季', content_type: 1001 }] },
        ...Array.from({ length: 9 }, (_, idx) => ({
          video_data: [{ series_id: String(200010 + idx), title: `无关推荐${idx}`, content_type: 1004 }]
        }))
      ]
    }]
  };

  let calls = 0;
  const merged = await app.searchApp('持械入宋', {
    page: 1,
    request: async () => {
      calls++;
      return calls === 1 ? page1Payload : page2TailPayload;
    }
  });
  assert.equal(calls, 2);
  assert.equal(merged.page, 1);
  assert.deepEqual(merged.results.map(r => r.series_id), ['100001', '100002', '100003']);
  assert.equal(merged.hasMore, false);
  assert.equal(merged.nextPage, null);

  let failCalls = 0;
  const fallback = await app.searchApp('持械入宋', {
    page: 1,
    request: async () => {
      failCalls++;
      if (failCalls === 2) throw new Error('network error');
      return page1Payload;
    }
  });
  assert.equal(fallback.results.length, 2);
  assert.equal(fallback.hasMore, true);
});

test('App search supports tab_type 29, alias_name title promotion, actor highlight matching, and trailingUnmatched >= 10 cutoff', () => {
  const { signedSearchRequest } = require('../../src/server/native/app-source');
  const signed = signedSearchRequest({
    keyword: '持械入宋',
    page: 1,
    identity: {
      device_id: '123456789012345',
      iid: '234567890123456',
      cdid: '11111111-1111-4111-8111-111111111111'
    }
  });
  assert.match(signed.url, /tab_type=29/);
  assert.match(signed.url, /version_code=73932/);

  const tab29Payload = {
    search_tabs: [
      { tab_type: 11, has_more: true, data: [] },
      {
        tab_type: 29,
        has_more: true,
        next_offset: 20,
        search_id: 'sid-29',
        data: [
          {
            video_data: [{ series_id: '7671966197985856536', title: '持械入宋', episode_cnt: 100, content_type: 1004 }],
            search_high_light: {
              title: { text: '持械入宋' },
              alias_name: { text: '持械入宋：第一季' }
            }
          }
        ]
      }
    ]
  };
  const promoted = app.parseSearchPayload(tab29Payload, { page: 1, keyword: '持械入宋' });
  assert.equal(promoted.results.length, 1);
  assert.equal(promoted.results[0].series_title, '持械入宋：第一季');
  assert.equal(promoted.hasMore, true);

  const prefixPromotedPayload = {
    search_tabs: [{
      tab_type: 29,
      has_more: false,
      data: [
        {
          video_data: [{ series_id: '7671966197985856537', title: '燃春续昼', episode_cnt: 65, content_type: 1004 }],
          search_high_light: {
            title: { text: '燃春续昼' },
            alias_name: { text: '第二季燃春续昼' }
          }
        },
        {
          video_data: [{ series_id: '7671966197985856538', title: '山河版本', alias_name: '持械入宋前传', episode_cnt: 80, content_type: 1004 }]
        }
      ]
    }]
  };
  const prefixPromoted = app.parseSearchPayload(prefixPromotedPayload, { page: 1, keyword: '燃春续昼' });
  assert.equal(prefixPromoted.results.length, 1);
  assert.equal(prefixPromoted.results[0].series_title, '第二季燃春续昼');
  const unrelatedAlias = app.parseSearchPayload(prefixPromotedPayload, { page: 1, keyword: '持械入宋' });
  assert.equal(unrelatedAlias.results.length, 1);
  assert.equal(unrelatedAlias.results[0].series_title, '山河版本');

  const actorPayload = {
    search_tabs: [{
      tab_type: 29,
      has_more: true,
      data: [{
        video_data: [{ series_id: '7706160633519033369', title: '许你向阳', episode_cnt: 82, content_type: 1004 }],
        search_high_light: {
          actor: { text: '王小亿,代高政,宁一', rich_text: '王小亿,<em>代高政</em>,宁一' }
        }
      }]
    }]
  };
  const actorMatched = app.parseSearchPayload(actorPayload, { page: 1, keyword: '代高政' });
  assert.equal(actorMatched.results.length, 1);
  assert.equal(actorMatched.results[0].series_title, '许你向阳');

  const narrowPayload = {
    search_tabs: [{
      tab_type: 29,
      has_more: true,
      data: [
        ...Array.from({ length: 5 }, (_, idx) => ({
          video_data: [{ series_id: String(300001 + idx), title: `好一个乖乖女${idx}`, content_type: 1004 }]
        })),
        ...Array.from({ length: 12 }, (_, idx) => ({
          video_data: [{ series_id: String(300100 + idx), title: `无关推荐${idx}`, content_type: 1004 }]
        }))
      ]
    }]
  };
  const narrowParsed = app.parseSearchPayload(narrowPayload, { page: 1, keyword: '好一个乖乖女' });
  assert.equal(narrowParsed.results.length, 5);
  assert.equal(narrowParsed.hasMore, false);
});
