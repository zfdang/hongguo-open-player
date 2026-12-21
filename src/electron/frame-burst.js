// SPDX-License-Identifier: GPL-3.0-only
const fs = require('node:fs/promises');
const path = require('node:path');

const pad = (n, width = 2) => String(n).padStart(width, '0');

function playbackTime(ms) {
  return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map(n => pad(n)).join('-') + '.' + pad(ms % 1000, 3);
}

async function saveFrameBurst(pictures, episode, frames) {
  if (!Number.isSafeInteger(episode) || episode < 1 || !Array.isArray(frames) ||
      !frames.length || frames.length > 11) throw new Error('无效的截图请求');

  let total = 0;
  for (const { ms, jpeg } of frames) {
    if (!Number.isSafeInteger(ms) || ms < 0 || !(jpeg instanceof Uint8Array) ||
        jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg.at(-2) !== 0xff || jpeg.at(-1) !== 0xd9) {
      throw new Error('无效的截图数据');
    }
    total += jpeg.byteLength;
  }
  if (total > 96 * 1024 * 1024) throw new Error('截图数据过大');

  const dir = path.join(pictures, 'hongguo');
  await fs.mkdir(dir, { recursive: true });
  const now = new Date();
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('');
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => pad(n)).join('');
  const prefix = `${date}_${time}_${pad(now.getMilliseconds(), 3)}_第${episode}集`;
  for (const [index, { ms, jpeg }] of frames.entries()) {
    const name = `${prefix}_${playbackTime(ms)}_${pad(index + 1)}.jpg`;
    await fs.writeFile(path.join(dir, name), jpeg, { flag: 'wx' });
  }
  return frames.length;
}

module.exports = { saveFrameBurst };
