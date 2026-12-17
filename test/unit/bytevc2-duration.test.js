const { test } = require('node:test');
const assert = require('node:assert/strict');
const StreamService = require('../../src/server/services/streamService').constructor;

// 回归：durationSec 必须从取址结果透传到转码器，否则 transcodeLimitBytes 会把
// 输出上限锁死在 128MB，长集（如 168s 的开篇合集）转码结果超限被 kill。

test('buffered ByteVC2 transcode receives the play-info duration', async () => {
  const appSource = require('../../src/server/native/app-source');
  const original = appSource.fetchAppPlayUrl;
  const duration = 168;
  const received = [];
  const service = new StreamService({ transcode: async (buffer, key, signal, durationSec) => {
    received.push(durationSec);
    return Buffer.from('playable');
  } });
  appSource.fetchAppPlayUrl = async () => ({ codec: 'bytevc2', duration, url: 'https://example.com/video', contentKey: '' });
  service.downloadFastestMedia = async (_variants, variant) => ({ buffer: Buffer.from('encrypted'), variant });
  try {
    const signal = new AbortController().signal;
    await service.getDecryptedBuffer('123', 'auto', { signal });
    assert.deepEqual(received, [duration]);
  } finally {
    service.shutdown();
    appSource.fetchAppPlayUrl = original;
  }
});

test('progressive ByteVC2 transcode receives the plan duration', async () => {
  const http = require('node:http');
  const appSource = require('../../src/server/native/app-source');
  const original = appSource.fetchAppPlayUrl;
  const duration = 168;
  const received = [];
  const service = new StreamService({ progressiveTranscode: async function* (_input, _key, _signal, durationSec) {
    received.push(durationSec);
    yield Buffer.from('fragment');
  } });
  appSource.fetchAppPlayUrl = async () => ({ codec: 'bytevc2', duration, url: 'https://example.com/video', contentKey: '' });
  service.downloadFastestMedia = async (_variants, variant) => ({ buffer: Buffer.from('encrypted'), variant });
  const server = http.createServer((req, res) => {
    req.query = { mse: 'stream' };
    service.handleStream(req, res, '123');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(await response.text(), 'fragment');
    assert.deepEqual(received, [duration]);
  } finally {
    service.shutdown();
    appSource.fetchAppPlayUrl = original;
    await new Promise(resolve => server.close(resolve));
  }
});
