// 封面 URL 规范化：上游部分接口返回 Chromium 无法解码的 HEIC / 带签名图片，
// 统一转换为公开可访问的 JPEG 变体，避免观影历史、收藏、详情页出现空白封面。

const TRUSTED_HOST = /(^|\.)(fqnovelpic\.com|byteimg\.com)$/i;
const PUBLIC_JPEG_HOST = 'https://p3-novel.byteimg.com';

function normalizeCover(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return raw;
    // 只处理受信任的 novel-pic 对象；其他域名（含第三方图床）原样保留。
    if (!TRUSTED_HOST.test(url.hostname) || !url.pathname.startsWith('/novel-pic/')) return raw;
    const basePath = url.pathname.split('~', 1)[0].replace(/\.(heic|jpeg|jpg|png|webp)$/i, '');
    return `${PUBLIC_JPEG_HOST}${basePath}~tplv-shrink:640:0.image`;
  } catch (_) {
    return raw;
  }
}

module.exports = { normalizeCover };
