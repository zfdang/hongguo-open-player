// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCover } = require('../../src/server/native/cover');

const PUBLIC_JPEG = 'https://p3-novel.byteimg.com/novel-pic/29fdd9359c5ebca2ad2f748464b054f9~tplv-shrink:640:0.image';

test('normalizeCover converts signed HEIC covers to public JPEG variants', () => {
  const signedHeic = 'https://p3-reading-sign.fqnovelpic.com/novel-pic/29fdd9359c5ebca2ad2f748464b054f9~tplv-81nmtwyey9-superreso-aifit:1200:0.heic?lk3s=253f70db&x-expires=1801753714&x-signature=AJTzWpgpw8MhZOqY%2FONG6gsge04%3D';
  assert.equal(normalizeCover(signedHeic), PUBLIC_JPEG);
});

test('normalizeCover preserves external images, empty values and malformed input', () => {
  const external = 'https://img.example.com/cover/abc.jpeg?x=1';
  assert.equal(normalizeCover(external), external);
  assert.equal(normalizeCover(''), '');
  assert.equal(normalizeCover(null), '');
  assert.equal(normalizeCover(undefined), '');
  assert.equal(normalizeCover('not a url'), 'not a url');
});

test('normalizeCover is idempotent for already-normalized covers', () => {
  assert.equal(normalizeCover(PUBLIC_JPEG), PUBLIC_JPEG);
  assert.equal(normalizeCover(normalizeCover(PUBLIC_JPEG)), PUBLIC_JPEG);
});
