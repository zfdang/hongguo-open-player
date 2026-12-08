const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('../../src/server');
const http = require('node:http');
const { EventEmitter } = require('node:events');

test('occupied preferred ports fall back without crashing or disturbing the existing service', async t => {
  const existing = http.createServer((req, res) => res.end('existing instance'));
  await new Promise(resolve => existing.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => existing.close(resolve)));
  const occupiedPort = existing.address().port;
  const { server, port } = await startServer(occupiedPort);
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.notEqual(port, occupiedPort);
  assert.equal(server.address().address, '127.0.0.1');
  assert.equal(server.address().port, port);
  assert.equal(await (await fetch(`http://127.0.0.1:${occupiedPort}`)).text(), 'existing instance');
  assert.equal((await fetch(`http://127.0.0.1:${port}`)).status, 200);
});

test('concurrent startup requests receive distinct listening servers', async t => {
  const first = await startServer(0);
  t.after(() => new Promise(resolve => first.server.close(resolve)));
  const others = await Promise.all([startServer(first.port), startServer(first.port)]);
  for (const { server } of others) t.after(() => new Promise(resolve => server.close(resolve)));
  assert.equal(new Set([first.port, ...others.map(result => result.port)]).size, 3);
  for (const { port } of others) assert.equal((await fetch(`http://127.0.0.1:${port}`)).status, 200);
});

test('startup rejects non-conflict and fallback bind failures without reading a null address', async t => {
  const original = http.createServer;
  t.after(() => { http.createServer = original; });
  for (const codes of [['EACCES'], ['EADDRINUSE', 'EACCES']]) {
    const ports = [];
    const attempts = [];
    http.createServer = () => {
      const server = new EventEmitter();
      server.address = () => { assert.fail('failed servers have no listening address'); };
      server.listen = (port, host) => {
        ports.push(port);
        assert.equal(host, '127.0.0.1');
        const code = codes[attempts.length - 1];
        queueMicrotask(() => server.emit('error', Object.assign(new Error('bind failed'), { code })));
      };
      attempts.push(server);
      return server;
    };
    await assert.rejects(startServer(8899), error => error.code === 'EACCES');
    assert.deepEqual(ports, codes.length === 1 ? [8899] : [8899, 0]);
    for (const server of attempts) assert.equal(server.listenerCount('listening'), 0);
  }
});

test('loopback API blocks foreign origins and hosts and returns JSON errors', async t => {
  const { server, port } = await startServer(0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${port}`;
  const home = await fetch(base);
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await fetch(`${base}/api/history`)).status, 401);
  assert.equal((await fetch(`${base}/API/history`)).status, 401);
  assert.equal((await fetch(`${base}/Api/History`)).status, 401);
  const rawSetCookie = home.headers.get('set-cookie');
  const Cookie = rawSetCookie.split(';')[0];
  const apiFetch = (url, options = {}) => fetch(url, { ...options, headers: { Cookie, ...options.headers } });
  assert.equal((await apiFetch(`${base}/api/history`)).status, 200);
  assert.equal((await apiFetch(`${base}/API/history`)).status, 200);
  assert.equal((await apiFetch(`${base}/api/history`, { headers: { Origin: base } })).status, 200);
  for (const headers of [{ Origin: 'https://evil.example' }, { Host: `evil.example:${port}` }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    const status = await new Promise((resolve, reject) => {
      http.get(`${base}/api/history`, { headers }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(status, 403, JSON.stringify(headers));
  }
  const missing = await apiFetch(`${base}/api/missing`);
  assert.equal(missing.status, 404);
  assert.equal(typeof (await missing.json()).error, 'string');
  assert.equal((await apiFetch(`${base}/api/progress`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
});

test('API exceptions do not expose filesystem or upstream request details', async t => {
  const service = require('../../src/server/services/dramaService');
  const original = service.getSeriesDetail;
  service.getSeriesDetail = async () => { throw new Error('secret /private/data/file.json?auth=private'); };
  t.after(() => { service.getSeriesDetail = original; });
  const { server, port } = await startServer(0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${port}`;
  const home = await fetch(base);
  const response = await fetch(`${base}/api/series/1`, { headers: { Cookie: home.headers.get('set-cookie').split(';')[0] } });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, '操作失败，请稍后重试');
});

test('servers on different ports isolate cookies via port-specific cookie names', async t => {
  const s1 = await startServer(0);
  t.after(() => new Promise(resolve => s1.server.close(resolve)));
  const s2 = await startServer(0);
  t.after(() => new Promise(resolve => s2.server.close(resolve)));

  const home1 = await fetch(`http://127.0.0.1:${s1.port}`);
  const home2 = await fetch(`http://127.0.0.1:${s2.port}`);

  const cookies1 = typeof home1.headers.getSetCookie === 'function' ? home1.headers.getSetCookie() : [home1.headers.get('set-cookie')];
  const portCookie1 = cookies1.find(c => c.startsWith(`player_session_${s1.port}=`))?.split(';')[0];
  assert.ok(portCookie1, `Must set port-specific cookie player_session_${s1.port}`);

  const cookies2 = typeof home2.headers.getSetCookie === 'function' ? home2.headers.getSetCookie() : [home2.headers.get('set-cookie')];
  const s2GenericToken = cookies2.find(c => c.startsWith('player_session='))?.split(';')[0];

  const browserCookieHeader = `${s2GenericToken}; ${portCookie1}`;
  const res1 = await fetch(`http://127.0.0.1:${s1.port}/api/history`, {
    headers: { Cookie: browserCookieHeader }
  });
  assert.equal(res1.status, 200);
});

test('system log diagnostics endpoints return 200 and open paths', async t => {
  const { server, port } = await startServer(0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${port}`;
  const home = await fetch(base);
  const Cookie = home.headers.get('set-cookie').split(';')[0];
  const apiFetch = (url, opts = {}) => fetch(url, { ...opts, headers: { Cookie, ...opts.headers } });

  const getLogsRes = await apiFetch(`${base}/api/system/logs`);
  assert.equal(getLogsRes.status, 200);
  const logsData = await getLogsRes.json();
  assert.ok(logsData.logFile);
  assert.ok(logsData.logDir);

  const openDirRes = await apiFetch(`${base}/api/system/open-log-dir`, { method: 'POST' });
  assert.equal(openDirRes.status, 200);
  const openDirData = await openDirRes.json();
  assert.equal(openDirData.success, true);
  assert.ok(openDirData.logDir);

  const openFileRes = await apiFetch(`${base}/api/system/open-log-file`, { method: 'POST' });
  assert.equal(openFileRes.status, 200);
  const openFileData = await openFileRes.json();
  assert.equal(openFileData.success, true);
  assert.ok(openFileData.logFile);
});

test('all GitHub Actions workflow files are valid YAML', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const jsyaml = require('js-yaml');
  const workflowsDir = path.resolve(__dirname, '../../.github/workflows');
  if (fs.existsSync(workflowsDir)) {
    const files = fs.readdirSync(workflowsDir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml'));
    assert.ok(files.length > 0, 'Must have at least one workflow file');
    for (const file of files) {
      const fullPath = path.join(workflowsDir, file);
      const content = fs.readFileSync(fullPath, 'utf8');
      const parsed = jsyaml.load(content);
      assert.ok(parsed && typeof parsed === 'object', `Workflow ${file} must parse into a YAML object`);
      assert.ok(parsed.name, `Workflow ${file} must have a name attribute`);
    }
  }
});

test('near-end prefetch endpoint requires a session and validates the episode', async t => {
  const service = require('../../src/server/services/streamService');
  const original = service.prefetch;
  const calls = [];
  service.prefetch = (...args) => calls.push(args);
  t.after(() => { service.prefetch = original; });
  const { server, port } = await startServer(0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(`${base}/api/prefetch/123`, { method: 'POST' })).status, 401);
  const home = await fetch(base);
  const cookie = home.headers.get('set-cookie').split(';')[0];
  const options = { method: 'POST', headers: { Cookie: cookie } };
  assert.equal((await fetch(`${base}/api/prefetch/invalid`, options)).status, 400);
  assert.equal((await fetch(`${base}/api/prefetch/123`, options)).status, 202);
  assert.equal((await fetch(`${base}/api/prefetch/124?next_vids=125,126`, options)).status, 202);
  assert.deepEqual(calls, [
    ['123', 'auto', true, 45000, []],
    ['124', 'auto', true, 45000, ['125', '126']]
  ]);
});

test('device API returns current device and supports manual reset to rotate device ID', async t => {
  const appSource = require('../../src/server/native/app-source');
  const originalRequest = appSource.requestJson;
  let registerSeq = 1;
  appSource.requestJson = async (url) => {
    if (url.includes('device_register')) {
      const id = String(800000000000000 + registerSeq++);
      const res = { device_id_str: id, install_id_str: id, code: 0 };
      Object.defineProperty(res, '_headers', {
        value: { 'set-cookie': [`install_id=${id}; Path=/`] },
        enumerable: false
      });
      return res;
    }
    return { code: 0 };
  };
  t.after(() => { appSource.requestJson = originalRequest; });

  const { server, port } = await startServer(0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${port}`;
  const home = await fetch(base);
  const cookie = home.headers.get('set-cookie').split(';')[0];
  const options = { headers: { Cookie: cookie } };

  // 1. GET /api/device
  const getRes = await fetch(`${base}/api/device`, options);
  assert.equal(getRes.status, 200);
  const initialDevice = await getRes.json();
  assert.equal(initialDevice.success, true);
  assert.ok(/^\d{10,30}$/.test(initialDevice.device_id));

  // 2. POST /api/device/reset
  const resetRes = await fetch(`${base}/api/device/reset`, { method: 'POST', ...options });
  assert.equal(resetRes.status, 200);
  const resetData = await resetRes.json();
  assert.equal(resetData.success, true);
  assert.ok(/^\d{10,30}$/.test(resetData.device.device_id));
  assert.notEqual(resetData.device.device_id, initialDevice.device_id);

  // 3. Subsequent GET /api/device should return the new device
  const afterRes = await fetch(`${base}/api/device`, options);
  const afterDevice = await afterRes.json();
  assert.equal(afterDevice.device_id, resetData.device.device_id);
});

test('opening a path with no system launcher installed does not crash the server', async () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const script = `
    Object.defineProperty(process, 'platform', { value: 'linux' });
    delete process.env.NODE_ENV; delete process.env.CI;
    const { startServer } = require(${JSON.stringify(path.join(__dirname, '../../src/server'))});
    (async () => {
      const { server, port } = await startServer(0);
      const home = await fetch('http://127.0.0.1:' + port + '/');
      const cookie = home.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
      const res = await fetch('http://127.0.0.1:' + port + '/api/system/open-log-dir', { method: 'POST', headers: { cookie } });
      await new Promise(r => setTimeout(r, 300));
      console.log('alive ' + res.status);
      server.close(); process.exit(0);
    })();
  `;
  const env = { ...process.env, PATH: path.join(require('node:os').tmpdir(), 'no-such-bin-dir') };
  delete env.NODE_ENV; delete env.CI;
  const result = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /alive 200/);
});
