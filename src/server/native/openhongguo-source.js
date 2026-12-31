// SPDX-License-Identifier: Apache-2.0
// openhongguo 播放通道：基于 Go SDK 编译的 WebAssembly，内置匿名设备注册与协议签名。
// 作为 App 取址通道（fetchAppPlayUrl）失败后的降级来源，返回与 App 通道一致的
// playInfo 契约（url / contentKey(hex) / codec / variants / duration / userAgent），
// 使下游 /api/play、/api/stream、CENC 解密、Range 分片链路无需改动即可复用。
'use strict';

const path = require('node:path');
const logger = require('../services/logger');
const { isPublicMediaUrl } = require('./web-media-guard');

const OKHTTP_UA = 'okhttp/4.12.0';
const ANONYMOUS_LIMIT_COOLDOWN_MS = 60_000;

let anonymousLimitedUntil = 0;
let resettingDevice = null;

function isSafeHttpsMediaUrl(value) {
  if (!isPublicMediaUrl(value)) return false;
  try {
    return new URL(String(value)).protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function resetDeviceOnce(client) {
  if (typeof client?.resetDevice !== 'function') return Promise.resolve();
  if (!resettingDevice) {
    resettingDevice = Promise.resolve()
      .then(() => client.resetDevice())
      .catch(() => {})
      .finally(() => {
        resettingDevice = null;
      });
  }
  return resettingDevice;
}

function notePlaybackFailure(error) {
  if (error?.code === 'ANONYMOUS_LIMITED') {
    anonymousLimitedUntil = Date.now() + ANONYMOUS_LIMIT_COOLDOWN_MS;
  }
  return error;
}

function resetStateForTest(client) {
  clientPromise = client ? Promise.resolve(client) : null;
  anonymousLimitedUntil = 0;
  resettingDevice = null;
}

// openhongguo 是 ESM-only 包，用动态 import 加载并缓存；零运行时依赖，WASM 自包含。
// 通过 createRequire 保证在非 ESM 的 CommonJS 环境中也能解析到包位置。
let clientPromise = null;

function profilePath() {
  const dataDir = process.env.HONGGUO_DATA_DIR || path.join(__dirname, '../../../data');
  return path.join(dataDir, 'openhongguo', 'anonymous.json');
}

async function getClient() {
  if (!clientPromise) {
    clientPromise = import('openhongguo')
      .then(({ createClient, fileProfileStore }) => createClient({
        profile: fileProfileStore(profilePath()),
        retryAttempts: 1,
        deviceResets: 2,
        timeoutMs: 15000,
      }))
      .catch(error => {
        clientPromise = null;
        throw error;
      });
  }
  return clientPromise;
}

// 重置匿名设备（上游设备被拒时调用，与 App 通道的 /api/device/reset 语义一致）。
// 换设备后立即清除 ANONYMOUS_LIMITED 冷却，让新设备可以马上重试，不必干等 60 秒。
async function resetDevice() {
  const client = await getClient();
  await resetDeviceOnce(client);
  anonymousLimitedUntil = 0;
}

const H264_CODECS = ['h264', 'avc', 'avc1'];
const HEVC_CODECS = ['bytevc1', 'hvc1', 'hev1', 'hevc', 'h265'];
const BYTEVC2_CODECS = ['bytevc2', 'bvc2'];

function normalizeCodec(raw) {
  const codec = String(raw || '').toLowerCase();
  if (H264_CODECS.includes(codec)) return 'h264';
  if (BYTEVC2_CODECS.includes(codec)) return 'bytevc2';
  if (HEVC_CODECS.includes(codec)) return 'hevc';
  return codec;
}

function streamPixels(stream) {
  const pair = [stream?.width, stream?.height].map(Number);
  return pair.every(value => Number.isFinite(value) && value > 0) ? Math.min(...pair) : 0;
}

// 与参考仓库 openhongguo-source.js / 本项目 parseEntryPlayInfo 的选流逻辑一致：
// 优先 H.264，其次 HEVC；按清晰度与编码排序，过滤掉无安全地址或不支持的编码。
function selectStreams(streams, requestedQuality, allowLowerQuality, allowHevc, allowHevcTranscode = false) {
  const target = requestedQuality === 'auto' ? 0 : Number.parseInt(requestedQuality, 10) || 0;
  const rows = (Array.isArray(streams) ? streams : [])
    .filter(stream => stream && !stream.dash && [stream.url, stream.backup_url].some(isSafeHttpsMediaUrl))
    .map(stream => {
      const codec = normalizeCodec(stream.codec);
      const pixels = streamPixels(stream);
      return {
        stream,
        codec,
        pixels,
        // HEVC 在客户端可硬解时排第一优先之外的位置；不可硬解但本地可转码时，
        // 仍然保留 HEVC 变体（交给 ffmpeg 转成 H.264），否则只有 HEVC 片源的剧集
        // 会被整集过滤成「无兼容片源」。
        codecRank: codec === 'h264' ? 0 : codec === 'hevc' ? 1 : codec === 'bytevc2' ? 2 : 9,
      };
    })
    .filter(row => row.codecRank < 9)
    .filter(row => allowHevc || allowHevcTranscode || row.codec === 'h264')
    .filter(row => requestedQuality === 'auto' || allowLowerQuality || !target || row.pixels >= target)
    .sort((a, b) => {
      if (requestedQuality === 'auto') {
        return a.codecRank - b.codecRank || b.pixels - a.pixels || (a.stream.hls ? 1 : 0) - (b.stream.hls ? 1 : 0);
      }
      const aMeets = !target || a.pixels >= target;
      const bMeets = !target || b.pixels >= target;
      if (aMeets !== bMeets) return Number(bMeets) - Number(aMeets);
      return (aMeets ? a.pixels - b.pixels : b.pixels - a.pixels)
        || a.codecRank - b.codecRank
        || (a.stream.hls ? 1 : 0) - (b.stream.hls ? 1 : 0);
    });
  if (!rows.length && requestedQuality !== 'auto' && !allowLowerQuality) {
    throw Object.assign(new Error(`openhongguo 暂无满足 ${requestedQuality} 的片源`), {
      code: 'QUALITY_UNAVAILABLE',
    });
  }
  if (!rows.length) {
    throw Object.assign(new Error('openhongguo 未返回兼容的片源'), { code: 'MISSING_MODEL' });
  }
  // auto 模式锁定最高清晰度层，避免静默降级到低清。
  if (requestedQuality === 'auto') {
    const best = rows[0].pixels;
    return rows.filter(row => row.pixels === best);
  }
  return rows;
}

// SDK 不支持 AbortSignal。取消时立即释放播放队列，保留共享任务并接收其迟到的结果。
async function waitForSdk(signal, start) {
  if (!signal) return start();
  signal.throwIfAborted();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([start(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * 用 openhongguo 解析单集播放地址，返回与 App 通道一致的 playInfo。
 * @param {string} vid 分集编号
 * @param {object} options { quality, allowLowerQuality, allowHevc, signal }
 */
async function fetchOpenhongguoPlayUrl(vid, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  const id = String(vid || '');
  if (!/^\d{1,30}$/.test(id)) throw new Error('分集编号无效');
  const requestedQuality = options.quality === 'auto' ? 'auto' : (options.quality || 'auto');
  const allowLowerQuality = options.allowLowerQuality === true;
  const allowHevc = options.allowHevc !== false;
  const allowHevcTranscode = options.allowHevcTranscode === true;
  const t0 = Date.now();
  logger.info('Openhongguo', `解析播放地址: vid=${id}, quality=${requestedQuality}, allowHevc=${allowHevc}`);

  if (anonymousLimitedUntil > Date.now()) {
    throw Object.assign(new Error('openhongguo 匿名通道冷却中，请稍后重试'), {
      code: 'ANONYMOUS_LIMITED',
    });
  }

  const client = await waitForSdk(signal, getClient);
  let result;
  try {
    result = await waitForSdk(signal, () => client.resolvePlayback(id));
  } catch (error) {
    signal?.throwIfAborted();
    // 设备被拒：并发去重重置匿名设备后重试（SDK 内部已做 deviceResets，这里兜底）。
    if (error?.code === 'DEVICE_REJECTED' && typeof client.resetDevice === 'function') {
      logger.warn('Openhongguo', `设备被拒，重置匿名设备后重试: vid=${id}`);
      await waitForSdk(signal, () => resetDeviceOnce(client));
      try {
        result = await waitForSdk(signal, () => client.resolvePlayback(id));
      } catch (retryError) {
        signal?.throwIfAborted();
        throw notePlaybackFailure(retryError);
      }
    } else {
      throw notePlaybackFailure(error);
    }
  }

  signal?.throwIfAborted();
  const playback = result?.playback;
  if (!playback || !Array.isArray(playback.streams) || !playback.streams.length) {
    throw Object.assign(new Error('openhongguo 未返回可播放片源'), { code: 'MISSING_MODEL' });
  }
  const rawKey = result?.contentKey?.key || '';
  const contentKey = /^[0-9a-f]{32}$/i.test(rawKey) ? rawKey.toLowerCase() : null;
  if (playback.protected && !contentKey) {
    throw Object.assign(new Error('openhongguo 未返回有效内容密钥'), { code: 'INVALID_RESPONSE' });
  }

  const rows = selectStreams(playback.streams, requestedQuality, allowLowerQuality, allowHevc, allowHevcTranscode);
  const variants = [];
  const seen = new Set();
  for (const row of rows) {
    for (const url of [row.stream.url, row.stream.backup_url].filter(isSafeHttpsMediaUrl)) {
      const normalizedUrl = new URL(String(url)).href;
      const identity = `${normalizedUrl}:${contentKey || ''}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      const quality = allowLowerQuality
        ? (row.pixels ? `${row.pixels}p` : (row.stream.definition || ''))
        : (requestedQuality === 'auto' ? (row.stream.definition || `${row.pixels}p`) : requestedQuality);
      variants.push({
        url: normalizedUrl,
        contentKey,
        codec: row.codec,
        source: 'openhongguo',
        vid: id,
        userAgent: OKHTTP_UA,
        quality,
        width: Number(row.stream.width) || 0,
        height: Number(row.stream.height) || 0,
      });
    }
  }
  if (!variants.length) {
    throw Object.assign(new Error('openhongguo 未返回有效视频地址'), { code: 'MISSING_MODEL' });
  }
  const chosen = variants[0];
  const duration = Number(playback.duration_seconds) || 0;
  logger.info('Openhongguo', `取址成功: vid=${id}, codec=${chosen.codec}, quality=${chosen.quality}, 变体数=${variants.length}, 时长=${duration}s, 耗时=${Date.now() - t0}ms`);
  return { ...chosen, variants, duration };
}

/**
 * 用 openhongguo 获取完整分集列表，返回与官网通道一致的契约。
 * 作为官网网页数据源失败后的直接降级来源。
 * @param {string} seriesId 剧集编号
 */
function extractSeriesTags(series) {
  const tags = [];
  const seen = new Set();
  const pushTag = value => {
    const clean = String(value || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    tags.push(clean);
  };
  if (typeof series?.category === 'string') {
    for (const part of series.category.split(/[,，、]/)) pushTag(part);
  }
  if (Array.isArray(series?.rows)) {
    for (const row of series.rows) {
      if (row && [3, 9, 40].includes(Number(row.kind)) && typeof row.text === 'string') {
        for (const part of row.text.split(/[,，、]/)) pushTag(part);
      }
    }
  }
  return tags;
}

async function fetchOpenhongguoEpisodeList(seriesId) {
  const sid = String(seriesId || '').trim();
  if (!/^\d{1,30}$/.test(sid)) throw Object.assign(new Error('剧集编号无效'), { status: 400 });
  const t0 = Date.now();
  logger.info('Openhongguo', `获取分集列表: seriesId=${sid}`);

  const client = await getClient();

  // SDK 的 getSeriesBatch 接口当前对所有剧集都返回 ANONYMOUS_LIMITED（空响应），
  // 但 getSeries / listEpisodes 正常。改用这两个接口组合取详情与全部分集，
  // 并按 cursor 翻页直到取完，避免只拿到第一页。
  const loadDetails = async () => {
    if (typeof client.getSeries === 'function' && typeof client.listEpisodes === 'function') {
      const series = await client.getSeries(sid);
      if (String(series?.id || '') !== sid) {
        throw Object.assign(new Error('openhongguo 未返回该剧详情'), { code: 'INVALID_RESPONSE' });
      }
      const rows = [];
      let cursor = '';
      for (;;) {
        const page = await client.listEpisodes(sid, cursor ? { pageSize: 100, cursor } : { pageSize: 100 });
        if (Array.isArray(page?.items)) rows.push(...page.items);
        if (!page?.has_more || !page?.cursor || page.cursor === cursor) break;
        cursor = page.cursor;
        if (rows.length > 5000) break; // 防止异常分页导致死循环
      }
      return { series, rows };
    }
    // 兼容旧版 SDK / 测试 mock：退回批量接口
    const details = await client.getSeriesBatch([sid]);
    const detail = Array.isArray(details) ? details[0] : null;
    return { series: detail?.series, rows: Array.isArray(detail?.episodes) ? detail.episodes : [] };
  };

  let details;
  try {
    details = await loadDetails();
  } catch (error) {
    // 分集列表也走匿名设备：设备被拒(DEVICE_REJECTED)或匿名被限流返回空(ANONYMOUS_LIMITED)
    // 都换一台设备重试一次，否则换设备入口对分集加载失败完全无效。
    const deviceIssue = error?.code === 'DEVICE_REJECTED' || error?.code === 'ANONYMOUS_LIMITED';
    if (deviceIssue && typeof client.resetDevice === 'function') {
      logger.warn('Openhongguo', `分集列表遇 ${error.code}，重置匿名设备后重试: seriesId=${sid}`);
      await resetDeviceOnce(client);
      anonymousLimitedUntil = 0;
      details = await loadDetails();
    } else {
      throw error;
    }
  }
  const { series, rows } = details;
  if (String(series?.id || '') !== sid || !rows.length) {
    throw Object.assign(new Error('openhongguo 未返回完整分集'), { code: 'INVALID_RESPONSE' });
  }
  const seriesTitle = series.title || '未命名短剧';
  const seriesCover = String(series.cover_url || '') || '';
  const episodes = rows.map((item, index) => ({
    vid: String(item.id || ''),
    vid_index: Number(item.number) > 0 ? Number(item.number) : index + 1,
    title: String(item.title || ''),
    series_id: sid,
    series_title: seriesTitle,
    cover: String(item.cover_url || '') || seriesCover,
  })).filter(ep => /^\d{1,30}$/.test(ep.vid));
  if (!episodes.length) {
    throw Object.assign(new Error('openhongguo 分集列表为空'), { code: 'INVALID_RESPONSE' });
  }
  episodes.sort((a, b) => a.vid_index - b.vid_index);
  logger.info('Openhongguo', `分集列表获取成功: seriesId=${sid}, 共 ${episodes.length} 集, 耗时=${Date.now() - t0}ms`);
  return {
    series_id: sid,
    series_title: seriesTitle,
    cover: seriesCover || (episodes[0] && episodes[0].cover) || '',
    total: episodes.length,
    intro: typeof series.description === 'string' ? series.description.trim() : '',
    tags: extractSeriesTags(series),
    episode_label: typeof series.right_text === 'string' ? series.right_text.trim() : '',
    source: 'openhongguo',
    episodes,
  };
}

module.exports = {
  fetchOpenhongguoPlayUrl,
  fetchOpenhongguoEpisodeList,
  resetDevice,
  profilePath,
  selectStreams,
  isSafeHttpsMediaUrl,
  resetStateForTest,
};
