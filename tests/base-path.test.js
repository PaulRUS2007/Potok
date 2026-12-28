import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig, normalizeBasePath } from '../server/config.js';
import { createApplication } from '../server/app.js';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const SERVICE_HEADERS = { 'X-Requested-With': 'potok', 'Content-Type': 'application/json' };

let app;
let base;
let tmpDir;
let cookie = '';

async function request(pathname, { method = 'GET', headers = {}, body, service = false } = {}) {
  const finalHeaders = { ...headers };
  if (service) Object.assign(finalHeaders, SERVICE_HEADERS);
  if (cookie && !finalHeaders.Cookie) finalHeaders.Cookie = cookie;
  const response = await fetch(base + pathname, {
    method,
    headers: finalHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await response.text();
  let data = null;
  if ((response.headers.get('content-type') || '').includes('application/json')) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { response, status: response.status, text, data };
}

function rawRequest(pathname, headers = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: pathname, method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'potok-base-'));
  const config = loadConfig(
    {
      DB_PATH: path.join(tmpDir, 'test.db'),
      ADMIN_PASSWORD: 'test-password-123',
      BASE_PATH: '/tds/',
      TRUST_PROXY: 'true',
      TIMEZONE: 'UTC',
      COOKIE_SECURE: 'false',
      HOST: '127.0.0.1',
      PORT: '0',
    },
    ROOT_DIR,
  );
  assert.equal(config.basePath, '/tds');
  app = createApplication({ config });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await app.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('normalizeBasePath accepts subpath forms and rejects unsafe values', () => {
  assert.deepEqual(normalizeBasePath(''), { basePath: '', valid: true });
  assert.deepEqual(normalizeBasePath(undefined), { basePath: '', valid: true });
  assert.deepEqual(normalizeBasePath('/'), { basePath: '', valid: true });
  assert.deepEqual(normalizeBasePath('tds'), { basePath: '/tds', valid: true });
  assert.deepEqual(normalizeBasePath('/tds'), { basePath: '/tds', valid: true });
  assert.deepEqual(normalizeBasePath('/tds/'), { basePath: '/tds', valid: true });
  assert.deepEqual(normalizeBasePath(' /my/app/ '), { basePath: '/my/app', valid: true });
  assert.deepEqual(normalizeBasePath('/a_b.c~1'), { basePath: '/a_b.c~1', valid: true });

  for (const bad of ['/tds//x', '/a b', '/../x', '/a/../b', '/a/./b', '//tds', '/tds?x=1', '/tds#x', '/tds%2f']) {
    const result = normalizeBasePath(bad);
    assert.equal(result.valid, false, `expected "${bad}" to be invalid`);
    assert.equal(result.basePath, '');
  }
});

test('loadConfig warns about an invalid BASE_PATH and keeps the root deployment', () => {
  const config = loadConfig(
    { DB_PATH: ':memory:', BASE_PATH: '/bad path/', ADMIN_PASSWORD: 'test-password-123' },
    tmpDir,
  );
  assert.equal(config.basePath, '');
  assert.ok(config.warnings.some((warning) => warning.includes('BASE_PATH')));

  const ok = loadConfig(
    { DB_PATH: ':memory:', BASE_PATH: '/tds', PUBLIC_BASE_URL: 'https://test.site/custom', ADMIN_PASSWORD: 'test-password-123' },
    tmpDir,
  );
  assert.equal(ok.basePath, '/tds');
  assert.equal(ok.publicBaseUrl, 'https://test.site/custom');
  assert.deepEqual(ok.warnings, []);
});

test('subpath prefix: root and prefix redirects, prefixed static assets only', async () => {
  const root = await request('/');
  assert.equal(root.status, 302);
  assert.equal(root.response.headers.get('location'), '/tds/');

  const noSlash = await request('/tds');
  assert.equal(noSlash.status, 302);
  assert.equal(noSlash.response.headers.get('location'), '/tds/');

  const withQuery = await request('/tds?utm=1');
  assert.equal(withQuery.status, 302);
  assert.equal(withQuery.response.headers.get('location'), '/tds/?utm=1');

  const page = await request('/tds/');
  assert.equal(page.status, 200);
  assert.match(page.response.headers.get('content-type'), /text\/html/);
  assert.match(page.response.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(page.text, /href="assets\/styles\.css"/);
  assert.match(page.text, /src="assets\/app\.js"/);
  assert.doesNotMatch(page.text, /(?:href|src)="\/(?:assets|favicon)/);

  const js = await request('/tds/assets/app.js');
  assert.equal(js.status, 200);
  assert.match(js.response.headers.get('content-type'), /text\/javascript/);

  const css = await request('/tds/assets/styles.css');
  assert.equal(css.status, 200);
  assert.match(css.response.headers.get('content-type'), /text\/css/);

  const favicon = await request('/tds/favicon.svg');
  assert.equal(favicon.status, 200);
  assert.match(favicon.response.headers.get('content-type'), /image\/svg\+xml/);

  // Без префикса статика и служебные адреса недоступны.
  assert.equal((await request('/assets/app.js')).status, 404);
  assert.equal((await request('/index.html')).status, 404);
  assert.equal((await request('/health')).status, 404);
  assert.equal((await request('/api/health')).status, 404);
  assert.equal((await request('/api/campaigns')).status, 404);

  const health = await request('/tds/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);

  const robots = await request('/tds/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(robots.text, /Disallow: \/tds\//);

  const traversal = await request('/tds/assets/%2e%2e/%2e%2e/package.json');
  assert.equal(traversal.status, 404);
  const backslash = await request('/tds/assets/..%5c..%5cpackage.json');
  assert.ok([400, 404].includes(backslash.status));
});

test('subpath prefix: login cookie is scoped to the prefix and API requires it', async () => {
  const unauth = await request('/tds/api/campaigns');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.data.error, 'Требуется авторизация');

  const unprefixedLogin = await request('/api/login', {
    method: 'POST',
    body: { password: 'test-password-123' },
    service: true,
  });
  assert.equal(unprefixedLogin.status, 404);

  const login = await request('/tds/api/login', {
    method: 'POST',
    body: { password: 'test-password-123' },
    service: true,
  });
  assert.equal(login.status, 200);
  const setCookie = login.response.headers.getSetCookie()[0];
  assert.match(setCookie, /^potok_session=/);
  assert.match(setCookie, /Path=\/tds(?:;|$)/);
  assert.match(setCookie, /HttpOnly/);
  cookie = setCookie.split(';')[0];

  const me = await request('/tds/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.role, 'admin');

  // После переезда из корня в подкаталог браузер присылает две cookie potok_session:
  // старую (Path=/) и новую (Path=/tds). Сессия должна находиться при любом порядке.
  const staleFirst = await request('/tds/api/me', {
    headers: { Cookie: `potok_session=stale-token; ${cookie}` },
  });
  assert.equal(staleFirst.status, 200);
  const validFirst = await request('/tds/api/me', {
    headers: { Cookie: `${cookie}; potok_session=stale-token` },
  });
  assert.equal(validFirst.status, 200);
});

test('subpath prefix: public campaign URLs, redirects and statistics live under the prefix', async () => {
  const payload = {
    name: 'Кампания в подкаталоге',
    status: 'active',
    defaultUrl: 'https://default.example/landing?click={click_id}',
    rules: [
      {
        title: 'Россия — смартфоны',
        url: 'https://ru.example/offer?click={click_id}&cc={country}',
        conditions: { countries: ['RU'], devices: ['mobile'] },
      },
    ],
  };
  const created = await request('/tds/api/campaigns', { method: 'POST', body: payload, service: true });
  assert.equal(created.status, 201);
  assert.equal(created.response.headers.get('location'), `/tds/api/campaigns/${created.data.campaign.id}`);
  const campaign = created.data.campaign;
  assert.equal(campaign.publicUrl, `${base}/tds/c/${campaign.publicId}`);

  // fetch() не позволяет подменить заголовок Host, поэтому используем http.request.
  const withProto = await rawRequest('/tds/api/campaigns', {
    Cookie: cookie,
    Host: 'test.site',
    'X-Forwarded-Proto': 'https',
  });
  assert.equal(withProto.status, 200);
  assert.equal(JSON.parse(withProto.text).items[0].publicUrl, `https://test.site/tds/c/${campaign.publicId}`);

  const detail = await request(`/tds/api/campaigns/${campaign.id}?days=30`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.campaign.publicUrl, `${base}/tds/c/${campaign.publicId}`);

  // Без префикса публичная ссылка не работает.
  const unprefixed = await request(`/c/${campaign.publicId}`);
  assert.equal(unprefixed.status, 404);

  const ua =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
  const visit = await request(`/tds/c/${campaign.publicId}?sub1=hello`, {
    headers: { 'User-Agent': ua, 'X-Forwarded-For': '77.88.55.88', 'Accept-Language': 'ru-RU,ru;q=0.9' },
  });
  assert.equal(visit.status, 302);
  assert.match(visit.response.headers.get('location'), /^https:\/\/ru\.example\/offer\?click=[a-f0-9]{16}&cc=RU$/);

  const head = await request(`/tds/c/${campaign.publicId}`, { method: 'HEAD' });
  assert.equal(head.status, 302);

  const wrongMethod = await request(`/tds/c/${campaign.publicId}`, { method: 'POST' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.response.headers.get('allow'), 'GET, HEAD');

  const missing = await request('/tds/c/doesnotexist');
  assert.equal(missing.status, 404);
  assert.match(missing.text, /Кампания не найдена/);

  const after = await request(`/tds/api/campaigns/${campaign.id}?days=30`);
  assert.equal(after.data.stats.clicks, 1);
  assert.equal(after.data.stats.countries[0].country, 'RU');

  const logout = await request('/tds/api/logout', { method: 'POST', body: {}, service: true });
  assert.equal(logout.status, 200);
  const cleared = logout.response.headers.getSetCookie()[0];
  assert.match(cleared, /Path=\/tds(?:;|$)/);
  assert.match(cleared, /Max-Age=0/);
  cookie = '';

  const me = await request('/tds/api/me');
  assert.equal(me.status, 401);
});
