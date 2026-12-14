const axios = require('axios');
const crypto = require('crypto');
const { URL } = require('node:url');
const { webMediaRequestOptions } = require('./web-media-guard');
const logger = require('../services/logger');

// ===== 优先使用官网网页版，未命中时直接降级到 openhongguo 通道 =====
// 官网 player 页是服务端渲染的：完整分集 vid 列表内嵌在 HTML 里，无需任何签名。
const SITE_ORIGIN = "https://hongguoduanju.com";
const WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const WEB_REFERER = SITE_ORIGIN + "/";

// ===== 官网网页版数据源实现 =====

const responseCache = new Map();
const pendingRequests = new Map();

/** 仅保留短期成功结果；重复点击共享请求，失败后立即允许重试。 */
async function cachedRequest(key, ttl, load, { force = false } = {}) {
  const cached = responseCache.get(key);
  if (!force && cached && cached.expires > Date.now()) return cached.value;
  responseCache.delete(key);
  if (!force && pendingRequests.has(key)) return pendingRequests.get(key);
  const request = Promise.resolve().then(load).then(value => {
    // A forced lookup owns the cache even if an older request finishes later.
    if (pendingRequests.get(key) === request) {
      responseCache.set(key, { value, expires: Date.now() + ttl });
      if (responseCache.size > 128) responseCache.delete(responseCache.keys().next().value);
    }
    return value;
  }).finally(() => {
    if (pendingRequests.get(key) === request) pendingRequests.delete(key);
  });
  pendingRequests.set(key, request);
  return request;
}

/** 拉取官网页面 HTML */
async function fetchSiteHtml(url, timeout = 30000, signal, { trustedOfficialDns = false } = {}) {
  let guarded = {};
  if (trustedOfficialDns) {
    try {
      if (new URL(url).origin === SITE_ORIGIN) {
        guarded = { ...webMediaRequestOptions(url, { trustedOfficialDns: true }), adapter: 'http' };
      }
    } catch (_) { /* a malformed URL is rejected by axios below */ }
  }
  const res = await axios.get(url, {
    ...guarded,
    headers: {
      'User-Agent': WEB_UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': WEB_REFERER,
    },
    timeout,
    responseType: 'text',
    maxRedirects: 5,
    signal,
  });
  return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
}

/**
 * 从官网 player 页内嵌 JSON 取完整分集列表
 * vid_list 按下标即集数顺序（下标 i → 第 i+1 集）
 */
function parseEpisodeListHtml(html, seriesId) {
  const router = require('./catalog').readRouterData(html);
  const data = router.loaderData?.['player_(series_id)/page']
    ?? router.loaderData?.['player_(series_id)/(vid)/page']
    ?? router.loaderData?.detail_page;
  const detail = data?.seriesDetail;
  // Read identity and episodes from the same current-player object, never recommendations.
  if (!data || data.isSuccess === false || !/^\d{1,30}$/.test(String(detail?.series_id || '')) ||
      String(detail.series_id) !== String(seriesId) ||
      (data.series_id != null && String(data.series_id) !== String(seriesId))) {
    throw new Error('官网返回的剧集与请求不一致或缺少剧集身份');
  }
  if (!Array.isArray(detail.vid_list)) throw new Error('官网页面未找到分集数据（vid_list）');
  const vids = detail.vid_list.map(String);
  if (vids.some(vid => /^v\d+_/i.test(vid))) {
    throw Object.assign(new Error('官网分集使用加密编号'), { code: 'WEB_OPAQUE_VIDS', retryable: false });
  }
  if (vids.some(vid => !/^\d{1,30}$/.test(vid)) || new Set(vids).size !== vids.length) {
    throw Object.assign(new Error('官网分集数据异常'), { retryable: false });
  }
  if (!vids.length) throw new Error('官网分集列表为空');

  const seriesTitle = typeof detail.series_name === 'string' ? detail.series_name : '未命名短剧';
  const cover = typeof detail.series_cover === 'string' ? detail.series_cover : '';
  const accessible = detail.accessible_episode_cnt;
  const webAccessibleEpisodes = accessible != null && /^\d+$/.test(String(accessible))
    ? Math.min(Number(accessible), vids.length) : null;

  const episodes = vids.map((vid, i) => ({
    vid,
    vid_index: i + 1,
    title: '',
    series_id: String(seriesId),
    series_title: seriesTitle,
    cover,
    web_available: webAccessibleEpisodes === null ? null : i < webAccessibleEpisodes,
  }));

  const intro = typeof detail.series_intro === 'string' ? detail.series_intro.trim() : '';
  const tags = Array.isArray(detail.tags) ? detail.tags.map(t => String(t).trim()).filter(Boolean) : [];
  const episodeLabel = typeof detail.episode_right_text === 'string' ? detail.episode_right_text.trim() : '';
  const celebrities = Array.isArray(detail.celebrities) ? detail.celebrities
    .filter(c => c && !c.is_label && (c.nickname || c.name))
    .map(c => ({
      actor_id: String(c.celebrity_id || c.actor_id || ''),
      name: String(c.nickname || c.name || '').trim(),
      avatar: typeof c.avatar === 'string' ? c.avatar : '',
      role: String(c.sub_title || c.role || '').trim()
    })) : [];
  const socialInfo = data?.seriesSocialInfo ? {
    rating: Number(data.seriesSocialInfo.rating) || null,
    rating_count: data.seriesSocialInfo.rating_count ? String(data.seriesSocialInfo.rating_count) : '',
    hot_text: data.seriesSocialInfo.hot_score_data?.text || '',
    like_count: data.seriesSocialInfo.series_like_count ? String(data.seriesSocialInfo.series_like_count) : '',
    favorite_count: data.seriesSocialInfo.series_favorite_count ? String(data.seriesSocialInfo.series_favorite_count) : ''
  } : null;

  return {
    series_id: String(seriesId),
    series_title: seriesTitle,
    cover: cover || (episodes[0] && episodes[0].cover) || '',
    total: episodes.length,
    web_accessible_episodes: webAccessibleEpisodes,
    episodes,
    intro,
    tags,
    episode_label: episodeLabel,
    social_info: socialInfo,
    celebrities,
    source: 'web', // 标记来源，便于排查
  };
}

/**
 * 获取全集剧集列表
 */
async function fetchEpisodeList(seriesId, options = {}) {
  if (!/^\d{1,30}$/.test(String(seriesId))) throw Object.assign(new Error('剧集编号无效'), { status: 400 });
  return cachedRequest(`episodes:${seriesId}`, 60000,
    () => fetchEpisodeListFresh(seriesId, { deadline: Number(options.deadline) || 0 }),
    { force: options.force === true });
}

function describeWebLoadError(error) {
  const message = String(error?.message || '');
  if (error?.code === 'ERR_CANCELED' || /aborted|canceled|timeout|ECONNABORTED|ETIMEDOUT/i.test(message)) {
    return '加载超时或连接中断';
  }
  return message || '加载失败';
}

function isNonRetryableWebError(error) {
  if (!error) return false;
  if (error.retryable === false || error.code === 'WEB_OPAQUE_VIDS') return true;
  const status = Number(error?.response?.status);
  return Number.isInteger(status) && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

const WEB_OPAQUE_COOLDOWN_MS = 5 * 60 * 1000;
let webOpaqueUntil = 0;

function resetWebEpisodeCooldownForTest() {
  webOpaqueUntil = 0;
}

async function fetchEpisodeListFromWeb(seriesId, deadline = 0) {
  // Some /player pages are served from a broken CDN edge (hang then abort), while the
  // detail route for the same series is healthy. Race both; parse whichever is valid.
  const id = String(seriesId);
  const race = async (timeout, trustedOfficialDns) => {
    const budget = deadline ? Math.min(timeout, deadline - Date.now()) : timeout;
    if (budget <= 0) throw new Error('加载超时或连接中断');
    const controller = new AbortController();
    const attempts = [
      () => fetchSiteHtml(`${SITE_ORIGIN}/player/${encodeURIComponent(id)}`, budget, controller.signal, { trustedOfficialDns }),
      () => fetchSiteHtml(`${SITE_ORIGIN}/detail?series_id=${encodeURIComponent(id)}`, budget, controller.signal, { trustedOfficialDns }),
    ].map(run => run().then(html => parseEpisodeListHtml(html, id)));
    attempts.forEach(promise => promise.catch(() => {}));
    try { return await Promise.any(attempts); }
    catch (aggregate) {
      const errors = aggregate.errors || [aggregate];
      if (errors.length > 0 && errors.every(isNonRetryableWebError)) {
        const opaque = errors.find(err => err?.code === 'WEB_OPAQUE_VIDS');
        const picked = opaque || errors[0];
        if (picked && picked.retryable !== false) picked.retryable = false;
        throw picked;
      }
      throw errors[0] || aggregate;
    }
    finally { controller.abort(); }
  };
  // A healthy page normally returns in well under a second. Do not leave the user
  // staring at a hung CDN edge for eight seconds; retry on fresh connections sooner.
  let firstValue = null;
  let firstError = null;
  let firstNonRetryable = false;
  let settleHedge = null;
  const cancelHedgeWait = () => {
    if (settleHedge) {
      const fn = settleHedge;
      settleHedge = null;
      fn();
    }
  };
  const first = race(1500, true).then(value => {
    firstValue = value;
    cancelHedgeWait();
    return value;
  }, error => {
    firstError = error;
    firstNonRetryable = isNonRetryableWebError(error);
    if (firstNonRetryable) cancelHedgeWait();
    throw error;
  });
  const hedge = (async () => {
    // Give the first attempt a short head start. A hung CDN edge usually reveals
    // itself within this window; a healthy page has already returned by then.
    const wait = deadline ? Math.min(600, Math.max(0, deadline - Date.now())) : 600;
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        settleHedge = null;
        resolve();
      }, wait);
      settleHedge = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    if (firstValue) return firstValue; // the first attempt won; do not add traffic
    if (firstNonRetryable) throw firstError;
    if (deadline && Date.now() >= deadline) throw new Error('加载超时或连接中断');
    // Keep trusted DNS for speed, but also retry the ordinary resolver so a blocked
    // DoH endpoint cannot take the whole episode list down.
    return Promise.any([race(3500, true), race(3500, false)]);
  })();
  try { return await Promise.any([first, hedge]); }
  catch (aggregate) {
    if (firstNonRetryable && firstError) {
      if (firstError.code === 'WEB_OPAQUE_VIDS') throw firstError;
      throw Object.assign(new Error(describeWebLoadError(firstError)), {
        code: firstError.code,
        retryable: false,
      });
    }
    const nested = (aggregate.errors || [aggregate]).flatMap(error => error?.errors || [error]);
    const opaque = nested.find(error => error?.code === 'WEB_OPAQUE_VIDS');
    if (opaque) throw opaque;
    const second = nested.find(error => error !== firstError) || nested[0] || aggregate;
    throw new Error(`${describeWebLoadError(firstError)}；重试失败：${describeWebLoadError(second)}`);
  }
}

async function fetchEpisodeListFresh(seriesId, { deadline = 0 } = {}) {
  const { fetchOpenhongguoEpisodeList } = require('./openhongguo-source');
  if (webOpaqueUntil > Date.now()) {
    try {
      return await fetchOpenhongguoEpisodeList(seriesId);
    } catch (openError) {
      logger.warn('HongguoNative', `openhongguo 冷却直通未命中，回试官网通道: seriesId=${seriesId}, 原因: ${openError.message}`);
      try {
        return await fetchEpisodeListFromWeb(seriesId, deadline);
      } catch (webErr) {
        throw new Error(`获取分集失败：openhongguo 通道（${openError.message}），官网数据源（${webErr.message}）`);
      }
    }
  }

  let webError;
  try {
    return await fetchEpisodeListFromWeb(seriesId, deadline);
  } catch (error) {
    webError = error;
    if (error?.code === 'WEB_OPAQUE_VIDS') {
      webOpaqueUntil = Date.now() + WEB_OPAQUE_COOLDOWN_MS;
    }
    logger.warn('HongguoNative', `官网网页分集获取未命中，降级至 openhongguo 通道: seriesId=${seriesId}, 原因: ${error.message}`);
  }
  try {
    return await fetchOpenhongguoEpisodeList(seriesId);
  } catch (fallbackError) {
    logger.error('HongguoNative', `openhongguo 分集降级失败: seriesId=${seriesId}, code=${fallbackError?.code || 'UNKNOWN'}, msg=${fallbackError?.message || ''}`);
    throw new Error(`获取分集失败：官网数据源（${webError.message}），openhongguo 通道（${fallbackError.message}）`);
  }
}

/**
 * FFmpeg 兼容 Base64 解码
 */
function avBase64Decode(s) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const table = {};
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  const dst = [];
  let i = 0;
  while (i + 4 <= s.length) {
    const vals = [];
    let ok = true;
    for (let j = 0; j < 4; j++) {
      const c = s.charCodeAt(i + j);
      if (c in table) {
        vals.push(table[c]);
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) {
      let v = 0;
      for (let j2 = 0; j2 < vals.length; j2++) {
        v = (v << 6) | vals[j2];
      }
      if (vals.length === 3) {
        dst.push((v >> 10) & 0xff);
        dst.push((v >> 2) & 0xff);
      } else if (vals.length === 2) {
        dst.push((v >> 4) & 0xff);
      }
      break;
    }
    const v = (vals[0] << 18) | (vals[1] << 12) | (vals[2] << 6) | vals[3];
    dst.push((v >> 16) & 0xff);
    dst.push((v >> 8) & 0xff);
    dst.push(v & 0xff);
    i += 4;
  }
  return Buffer.from(dst);
}

/**
 * spade_a -> 16 字节 AES Key
 */
function deriveKey(spadeA) {
  if (!spadeA) return null;
  const buf = avBase64Decode(spadeA);
  const L = buf.length;
  if (L < 3) return null;

  const key0 = buf[0] ^ buf[1] ^ buf[2];
  const x27 = key0 - 0x30;
  const w22 = L - key0 + 0x2f;
  if (x27 < 2 || w22 < 2 || w22 > L - 1) return null;

  const x21 = Buffer.from(buf.subarray(1, 1 + w22));
  let w11 = 0x55, w12 = 0xfa, w10 = 0xeb;
  for (let i = 0; i < x21.length; i++) {
    const w13 = x21[i];
    const pc = i.toString(2).split('1').length - 1;
    const w14 = (i & 1) === 0 ? w12 : w11;
    if ((i & 1) === 1) {
      w11 = w13;
    } else {
      w12 = w13;
    }
    const w13_xor = w14 ^ x21[i];
    const w14_sub = w10 - pc;
    x21[i] = (w14_sub + w13_xor) & 0xff;
  }

  const c0 = x21[0];
  let hval = 0;
  if (0x30 <= c0 && c0 <= 0x39) {
    hval = c0 - 0x30;
  } else if (0x61 <= c0 && c0 <= 0x7a) {
    hval = c0 - 0x57;
  } else {
    return null;
  }

  const w9 = w22 - hval;
  if (w9 < 2) return null;

  const strA = x21.subarray(1, 1 + w9 - 1).toString('ascii');
  if (strA.length !== 32) return null;

  try {
    return Buffer.from(strA, 'hex');
  } catch (e) {
    return null;
  }
}

/** CENC uses an eight-byte sample nonce followed by a zero counter. */
function decryptSample(key, nonce, cipher) {
  const iv = Buffer.alloc(16);
  nonce.copy(iv, 0);
  const decipher = crypto.createDecipheriv('aes-128-ctr', key, iv);
  return Buffer.concat([decipher.update(cipher), decipher.final()]);
}

/**
 * MP4 Box 结构解析
 */
function parseBoxes(data, start, end, depth = 0) {
  if (depth > 32) throw new Error('MP4 box nesting exceeds limit');
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      if (off + 16 > end) throw new Error('Truncated MP4 box header');
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (!Number.isSafeInteger(size) || size < hdr || off + size > end) throw new Error('Invalid MP4 box size');
    let children = null;
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta'].includes(typ)) {
      children = parseBoxes(data, off + hdr, off + size, depth + 1);
    }
    boxes.push({ typ, off, size, hdr, children });
    off += size;
  }
  if (off !== end) throw new Error('Truncated MP4 box');
  return boxes;
}

/**
 * 重建 moov box
 */
function rebuildMoov(data, moovOff, moovSize, top, order = top, relocate) {
  const moovBox = top.find(b => b.typ === 'moov');
  if (!moovBox) throw new Error('no moov box');

  function clone(box) {
    return {
      typ: box.typ,
      off: box.off,
      size: box.size,
      hdr: box.hdr,
      children: box.children ? box.children.map(clone) : null
    };
  }

  function prune(box) {
    if (!box.children) return box;
    const keep = [];
    for (const c of box.children) {
      if (['senc', 'saio', 'saiz', 'sgpd', 'sbgp'].includes(c.typ)) continue;
      keep.push(prune(c));
    }
    box.children = keep;
    return box;
  }

  const tree = prune(clone(moovBox));

  function* walkChildren(box) {
    for (const c of (box.children || [])) {
      yield c;
      for (const x of walkChildren(c)) yield x;
    }
  }

  const patches = {};
  for (const b of walkChildren(tree)) {
    if (b.typ === 'stsd') {
      const content = b.off + 8;
      const count = data.readUInt32BE(content + 4);
      let p = content + 8;
      const entries = [];
      for (let i = 0; i < count; i++) {
        let esize = data.readUInt32BE(p);
        const etyp = data.subarray(p + 4, p + 8).toString('latin1');
        if (etyp === 'encv' || etyp === 'enca') {
          const hdrSize = etyp === 'encv' ? 78 : 28;
          const children = parseBoxes(data, p + 8 + hdrSize, p + esize);
          let newType;
          if (etyp === 'enca') {
            if (data.readUInt16BE(p + 16) !== 0) throw new Error('Unsupported audio sample entry version');
            const sinf = children.find(child => child.typ === 'sinf');
            const frma = sinf && parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size).find(child => child.typ === 'frma');
            newType = frma && frma.size === frma.hdr + 4 ? data.toString('latin1', frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            if (!['mp4a', 'ac-3', 'ec-3', 'Opus', 'fLaC'].includes(newType)) throw new Error('Unsupported protected audio codec');
          }
          if (etyp === 'encv') {
            const sinf = children.find(child => child.typ === 'sinf');
            const frma = sinf && parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size).find(child => child.typ === 'frma');
            const original = frma && frma.size === frma.hdr + 4
              ? data.toString('latin1', frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            const avc = children.some(child => child.typ === 'avcC');
            const hevc = children.some(child => child.typ === 'hvcC');
            newType = original || (avc && !hevc ? 'avc1' : hevc && !avc ? 'hvc1' : null);
            if (!['avc1', 'avc3', 'hvc1', 'hev1'].includes(newType)
              || (newType.startsWith('avc') ? !avc || hevc : !hevc || avc)) {
              throw new Error('无法确定加密视频的原始编码（codec），请更换片源重试。');
            }
          }
          const entry = Buffer.alloc(8 + hdrSize);
          entry.writeUInt32BE(0, 0);
          entry.write(newType, 4, 4, 'latin1');
          data.copy(entry, 8, p + 8, p + 8 + hdrSize);

          const entryExtra = Buffer.concat(children.filter(child => child.typ !== 'sinf')
            .map(child => data.subarray(child.off, child.off + child.size)));
          const fullEntry = Buffer.concat([entry, entryExtra]);
          fullEntry.writeUInt32BE(fullEntry.length, 0);
          entries.push(fullEntry);
        } else {
          entries.push(data.subarray(p, p + esize));
        }
        p += esize;
      }
      const stsdHdr = Buffer.alloc(16);
      data.copy(stsdHdr, 0, b.off, content + 8);
      stsdHdr.writeUInt32BE(entries.length, 12);
      const fullStsd = Buffer.concat([stsdHdr, ...entries]);
      fullStsd.writeUInt32BE(fullStsd.length, 0);
      patches[b.off] = fullStsd;
    }
  }

  function serialize(box) {
    if (!box.children) {
      return patches[box.off] || data.subarray(box.off, box.off + box.size);
    }
    const body = Buffer.concat(box.children.map(serialize));
    const hdrb = Buffer.alloc(box.hdr);
    data.copy(hdrb, 0, box.off, box.off + box.hdr);
    if (box.hdr === 8) {
      hdrb.writeUInt32BE(8 + body.length, 0);
    } else {
      hdrb.writeUInt32BE(1, 0);
      hdrb.writeBigUInt64BE(BigInt(16 + body.length), 8);
    }
    return Buffer.concat([hdrb, body]);
  }

  const first = serialize(tree);
  const destinations = new Map();
  let destination = 0;
  for (const box of order) {
    destinations.set(box.off, destination);
    destination += box.typ === 'moov' ? first.length : box.size;
  }
  for (const b of walkChildren(tree)) {
    if (b.typ === 'stco' || b.typ === 'co64') {
      const count = data.readUInt32BE(b.off + b.hdr + 4);
      const stride = b.typ === 'co64' ? 8 : 4;
      if (b.hdr + 8 + count * stride > b.size) throw new Error('Invalid MP4 chunk table');
      for (let i = 0; i < count; i++) {
        const position = b.off + b.hdr + 8 + i * stride;
        const old = stride === 8 ? Number(data.readBigUInt64BE(position)) : data.readUInt32BE(position);
        if (relocate) {
          const updated = relocate(old, first.length);
          if (stride === 8) data.writeBigUInt64BE(BigInt(updated), position);
          else data.writeUInt32BE(updated, position);
          continue;
        }
        const source = top.find(box => old >= box.off && old < box.off + box.size);
        if (!Number.isSafeInteger(old) || !source) throw new Error('Invalid MP4 chunk offset');
        const updated = old + destinations.get(source.off) - source.off;
        if (stride === 8) data.writeBigUInt64BE(BigInt(updated), position);
        else data.writeUInt32BE(updated, position);
      }
    }
  }

  return serialize(tree);
}

function mp4TrackInfo(data, top, total) {
  const getBox = (boxes, type) => (boxes || []).find(box => box.typ === type);
  function* walkBoxes(boxes) {
    for (const box of boxes) { if (box.children) yield* walkBoxes(box.children); yield box; }
  }
  if (top.some(box => box.typ === 'moof')) throw new Error('Fragmented MP4 is not supported');
  const stbls = Array.from(walkBoxes(top)).filter(b => b.typ === 'stbl');
  const trackInfo = [];
  let sampleBudget = 0;
  for (const stbl of stbls) {
    const stsz = getBox(stbl.children, 'stsz');
    const stco = getBox(stbl.children, 'stco') || getBox(stbl.children, 'co64');
    const stsc = getBox(stbl.children, 'stsc');
    const senc = getBox(stbl.children, 'senc');
    const stsd = getBox(stbl.children, 'stsd');
    let encrypted = false;
    if (stsd) {
      let cursor = stsd.off + 16;
      const count = data.readUInt32BE(stsd.off + 12);
      for (let i = 0; i < count; i++) {
        if (cursor + 8 > stsd.off + stsd.size) throw new Error('Truncated MP4 sample description');
        const size = data.readUInt32BE(cursor);
        if (size < 8 || cursor + size > stsd.off + stsd.size) throw new Error('Invalid MP4 sample description');
        const type = data.toString('latin1', cursor + 4, cursor + 8);
        encrypted ||= type === 'encv' || type === 'enca';
        cursor += size;
      }
    }
    if (encrypted && (!stsz || !stco || !stsc || !senc)) throw new Error('Unsupported encrypted MP4 track layout');
    if (!stsz || !stco || !stsc) continue;

    const ss = data.readUInt32BE(stsz.off + 12);
    const n = data.readUInt32BE(stsz.off + 16);
    sampleBudget += n;
    if (sampleBudget > 100000) throw new Error('MP4 sample count exceeds budget');
    if (n > 100000 || (ss === 0 && 20 + n * 4 > stsz.size)) throw new Error('Invalid MP4 sample sizes');
    let sizes = [];
    if (ss === 0) {
      for (let i = 0; i < n; i++) {
        sizes.push(data.readUInt32BE(stsz.off + 20 + i * 4));
      }
    } else {
      sizes = new Array(n).fill(ss);
    }

    const nc = data.readUInt32BE(stco.off + 12);
    const chunkStride = stco.typ === 'co64' ? 8 : 4;
    if (16 + nc * chunkStride > stco.size) throw new Error('Invalid MP4 chunk offsets');
    const chunkOffs = [];
    for (let i = 0; i < nc; i++) {
      const position = stco.off + 16 + i * chunkStride;
      const offset = chunkStride === 8 ? Number(data.readBigUInt64BE(position)) : data.readUInt32BE(position);
      if (!Number.isSafeInteger(offset)) throw new Error('Unsafe MP4 chunk offset');
      chunkOffs.push(offset);
    }

    const ns = data.readUInt32BE(stsc.off + 12);
    if (16 + ns * 12 > stsc.size) throw new Error('Invalid MP4 sample-to-chunk table');
    const stscTab = [];
    for (let i = 0; i < ns; i++) {
      stscTab.push([
        data.readUInt32BE(stsc.off + 16 + i * 12),
        data.readUInt32BE(stsc.off + 20 + i * 12),
        data.readUInt32BE(stsc.off + 24 + i * 12),
      ]);
    }

    const ivs = [];
    if (senc) {
      const sc = data.readUInt32BE(senc.off + 12);
      if (data.readUInt32BE(senc.off + 8) !== 0 || sc !== n || senc.size !== 16 + sc * 8) {
        throw new Error('Unsupported CENC encryption layout (requires full samples and 8-byte IVs)');
      }
      for (let i = 0; i < sc; i++) {
        ivs.push(data.subarray(senc.off + 16 + i * 8, senc.off + 24 + i * 8));
      }
    }

    if (!senc && stbl.children.some(box => ['saio', 'saiz'].includes(box.typ))) throw new Error('Unsupported external CENC auxiliary data');
    if (n > 0 && (!stscTab.length || stscTab[0][0] !== 1)) throw new Error('Invalid first MP4 chunk');
    for (let i = 0; i < stscTab.length; i++) {
      const [first, samples] = stscTab[i];
      if (first < 1 || first > nc || samples < 1 || samples > n || (i && first <= stscTab[i - 1][0])) throw new Error('Invalid MP4 chunk mapping');
    }
    const chunkSpc = {};
    for (let i = 0; i < stscTab.length; i++) {
      const fc = stscTab[i][0];
      const spc = stscTab[i][1];
      const nxt = (i + 1 < stscTab.length) ? stscTab[i + 1][0] : (nc + 1);
      for (let ci = fc - 1; ci < nxt - 1; ci++) {
        chunkSpc[ci] = spc;
      }
    }

    const sampleOffs = [];
    let si = 0;
    for (let ci = 0; ci < nc; ci++) {
      let off = chunkOffs[ci];
      const spc = chunkSpc[ci] || 1;
      for (let s = 0; s < spc; s++) {
        if (si >= n) break;
        sampleOffs.push(off);
        off += sizes[si];
        si++;
      }
    }

    if (si !== n) throw new Error('MP4 sample-to-chunk count mismatch');
    trackInfo.push({ sizes, offs: sampleOffs, ivs, stco, encrypted });
  }

  return trackInfo;
}

function hasSampleEncryption(boxes) {
  return boxes.some(box => box.typ === 'senc' || (box.children && hasSampleEncryption(box.children)));
}

/**
 * 解密 CENC-AES-CTR 加密的 MP4（内存版）
 * 输入一个完整的加密 MP4 Buffer，返回解密并重建过 moov 的 Buffer。
 * 输入保持不变；整集兼容路径使用独立工作缓冲。
 */
function decryptMp4Buffer(input, key) {
  const data = Buffer.from(input);
  const total = data.length;
  const top = parseBoxes(data, 0, total);
  const moov = top.find(b => b.typ === 'moov');
  if (!moov) throw new Error('no moov box found in MP4');

  function getBox(boxes, typ) {
    return (boxes || []).find(b => b.typ === typ);
  }

  function* walkBoxes(boxes) {
    for (const b of boxes) {
      if (b.children) {
        for (const x of walkBoxes(b.children)) yield x;
      }
      yield b;
    }
  }

  const trackInfo = mp4TrackInfo(data, top, total);
  if ((hasSampleEncryption(top) || trackInfo.some(track => track.encrypted || track.ivs.length)) && (!Buffer.isBuffer(key) || key.length !== 16)) {
    throw new Error('Invalid CENC key');
  }

  for (const ti of trackInfo) {
    for (let i = 0; i < ti.offs.length; i++) {
      const off = ti.offs[i];
      const sz = ti.sizes[i];
      if (off + sz > total) throw new Error('MP4 sample exceeds file bounds');
      if (i < ti.ivs.length) {
        const nonce = ti.ivs[i].subarray(0, 8);
        const cipher = data.subarray(off, off + sz);
        const plain = decryptSample(key, nonce, cipher);
        plain.copy(data, off);
      }
    }
  }

  const order = [...top];
  const firstMedia = order.findIndex(box => box.typ === 'mdat');
  if (firstMedia >= 0 && order.indexOf(moov) > firstMedia) {
    order.splice(order.indexOf(moov), 1);
    order.splice(firstMedia, 0, moov);
  }
  const newMoov = rebuildMoov(data, moov.off, moov.size, top, order);
  const out = order.map(box => box.typ === 'moov'
    ? newMoov : data.subarray(box.off, box.off + box.size));
  const finalBuf = Buffer.concat(out);
  logger.info('HongguoDecrypt', `全量 MP4 CENC 解密与容器重写完成: 输入=${total} 字节, 输出=${finalBuf.length} 字节`);

  return finalBuf;
}

function createMp4StreamingPlan(metadata, boxes, total) {
  if (boxes.some(box => box.typ === 'moof')) throw new Error('Fragmented MP4 is not supported');
  const localBoxes = parseBoxes(metadata, 0, metadata.length);
  const moov = boxes.find(box => box.typ === 'moov');
  const order = boxes.filter(box => box !== moov);
  const firstMedia = order.findIndex(box => box.typ === 'mdat');
  if (!moov || firstMedia < 0) throw new Error('MP4 requires moov and mdat');
  order.splice(firstMedia, 0, moov);
  const tracks = mp4TrackInfo(metadata, localBoxes, total);
  const relocate = (offset, moovSize) => {
    if (!Number.isSafeInteger(offset)) throw new Error('Unsafe MP4 offset');
    let destination = 0;
    for (const box of order) {
      if (box.typ !== 'moov' && offset >= box.off && offset < box.off + box.size) return destination + offset - box.off;
      destination += box.typ === 'moov' ? moovSize : box.size;
    }
    throw new Error('MP4 offset outside media');
  };
  const rebuilt = rebuildMoov(metadata, 0, metadata.length, localBoxes, localBoxes, relocate);
  let size = 0;
  const segments = order.map(box => {
    const segment = { start: size, size: box.typ === 'moov' ? rebuilt.length : box.size,
      ...(box.typ === 'moov' ? { buffer: rebuilt } : { remote: box.off }) };
    size += segment.size;
    return segment;
  });
  const samples = tracks.flatMap(track => track.ivs.map((iv, index) => ({ offset: track.offs[index], size: track.sizes[index], iv })))
    .sort((a, b) => a.offset - b.offset);
  if (samples.length > 100000) throw new Error('MP4 sample count exceeds streaming budget');
  for (const sample of samples) if (!Number.isSafeInteger(sample.offset) || sample.offset + sample.size > total) throw new Error('Invalid encrypted MP4 sample');
  return { size, segments, samples, encrypted: hasSampleEncryption(localBoxes) || tracks.some(track => track.encrypted || track.ivs.length) };
}

function assertUnencryptedMp4(data) {
  const boxes = parseBoxes(data, 0, data.length);
  if (!boxes.some(box => box.typ === 'moov') || !boxes.some(box => box.typ === 'mdat')) throw new Error('MP4 requires moov and mdat');
  if (hasSampleEncryption(boxes) || mp4TrackInfo(data, boxes, data.length).some(track => track.encrypted || track.ivs.length)) {
    throw new Error('Invalid CENC key');
  }
}

module.exports = {
  fetchEpisodeList,
  fetchEpisodeListFromWeb,
  parseEpisodeListHtml,
  resetWebEpisodeCooldownForTest,
  deriveKey,
  decryptMp4Buffer,
  createMp4StreamingPlan,
  assertUnencryptedMp4,
  WEB_UA,
  WEB_REFERER,
};
