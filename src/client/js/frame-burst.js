// SPDX-License-Identifier: GPL-3.0-only
(function (root) {
  const SIDE = 5;

  async function encode(canvas, seconds) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.96));
    if (!blob) throw new Error('截图编码失败');
    return { ms: Math.max(0, Math.round(seconds * 1000)), jpeg: new Uint8Array(await blob.arrayBuffer()) };
  }

  // 先固定按键瞬间的画面，后续加载、解码都不操作正在播放的 video。
  async function capture(video, streamUrl) {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const frame = new VideoFrame(video);
    const seconds = frame.timestamp / 1e6;
    try {
      canvas.getContext('2d').drawImage(frame, 0, 0, canvas.width, canvas.height);
    } finally {
      frame.close();
    }
    const center = await encode(canvas, seconds);
    const before = [];
    const after = [];
    let input;
    let timer;
    try {
      const { Input, MP4, UrlSource, EncodedPacketSink, CanvasSink } = await import('/js/mediabunny.mjs');
      const url = new URL(streamUrl, location.origin);
      url.searchParams.delete('next_vid');
      url.searchParams.delete('refresh');
      if (url.searchParams.get('mse') === 'stream') url.searchParams.set('frames', '1');
      input = new Input({
        formats: [MP4],
        source: new UrlSource(url, { parallelism: 1, getRetryDelay: () => null })
      });
      timer = setTimeout(() => input.dispose(), 15000);
      const track = await input.getPrimaryVideoTrack();
      const packets = new EncodedPacketSink(track);
      // 按显示时间逐帧向前查找，避免按固定帧率估算导致重复或漏帧。
      const metadata = { metadataOnly: true };
      // VideoFrame 的时间戳以微秒为单位，向上补 1 微秒以容纳舍入误差。
      const current = await packets.getPacket(seconds + 1e-6, metadata);
      if (!current) return [center];
      const tick = 1 / await track.getTimeResolution();
      let start = current.timestamp;
      for (let i = 0; i < SIDE; i++) {
        const previous = await packets.getPacket(start - tick, metadata);
        if (!previous || previous.timestamp < 0 || previous.timestamp >= start) break;
        start = previous.timestamp;
      }

      const sink = new CanvasSink(track, { poolSize: 1 });
      for await (const sample of sink.canvases(start)) {
        const delta = sample.timestamp - current.timestamp;
        if (Math.abs(delta) < 2e-6 || sample.timestamp < start - 2e-6) continue;
        const frames = delta < 0 ? before : after;
        frames.push(await encode(sample.canvas, sample.timestamp));
        if (after.length === SIDE) break;
      }
    } catch (error) {
      console.warn('无法完整读取相邻帧，保留已截取的画面', error);
    } finally {
      clearTimeout(timer);
      input?.dispose();
    }
    return [...before.slice(-SIDE), center, ...after];
  }

  root.captureFrameBurst = capture;
})(window);
