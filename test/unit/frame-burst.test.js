const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { saveFrameBurst } = require('../../src/electron/frame-burst');

test('frame bursts use a fixed Pictures subfolder and sortable, Windows-compatible names', async t => {
  const pictures = await fs.mkdtemp(path.join(os.tmpdir(), 'pictures-'));
  t.after(() => fs.rm(pictures, { recursive: true, force: true }));
  const frames = Array.from({ length: 11 }, (_, i) => ({
    ms: 59800 + 40 * i, jpeg: Uint8Array.of(0xff, 0xd8, i, 0xff, 0xd9)
  }));
  assert.equal(await saveFrameBurst(pictures, 7, frames), 11);
  const dir = path.join(pictures, 'hongguo');
  const names = (await fs.readdir(dir)).sort();
  assert.equal(names.length, 11);
  assert.match(names[0], /^\d{8}_\d{6}_\d{3}_第7集_00-00-59\.800_01\.jpg$/);
  assert.match(names[5], /00-01-00\.000_06\.jpg$/);
  assert.match(names[10], /00-01-00\.200_11\.jpg$/);
  for (const [i, name] of names.entries()) {
    assert.equal((await fs.readFile(path.join(dir, name)))[2], i);
  }
  await saveFrameBurst(pictures, 7, frames);
  assert.equal((await fs.readdir(dir)).length, 22);
});

test('invalid frame data and unsafe filenames are rejected before writing', async t => {
  const pictures = await fs.mkdtemp(path.join(os.tmpdir(), 'pictures-'));
  t.after(() => fs.rm(pictures, { recursive: true, force: true }));
  const frame = { ms: 0, jpeg: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9) };
  await assert.rejects(saveFrameBurst(pictures, '../bad', [frame]));
  for (const invalid of [[], Array(12).fill(frame), [frame, { ...frame, ms: -1 }], [frame, { ms: 1, jpeg: Buffer.alloc(5) }]]) {
    await assert.rejects(saveFrameBurst(pictures, 1, invalid));
  }
  assert.deepEqual(await fs.readdir(pictures), []);
});
