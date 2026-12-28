import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../server/config.js';
import { createApplication } from '../server/app.js';

const UA_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
const UA_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const UA_WIN_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_WIN_FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0';
const UA_MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';

let app;
let base;
let tmpDir;
let cookie = '';
let campaign;
let clicksTotalBeforeHead;

async function api(pathname, { method = 'GET', body, auth = true, headers = {}, serviceHeader = true } = {}) {
  const requestHeaders = { ...headers };
  if (auth && cookie) requestHeaders.Cookie = cookie;
  if (method !== 'GET' && serviceHeader) requestHeaders['X-Requested-With'] = 'potok';
  if (body !== undefined) requestHeaders['Content-Type'] = 'application/json';
  const response = await fetch(base + pathname, {
    method,
    headers: requestHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  let data = null;
  if (response.status !== 204) {
    const type = response.headers.get('content-type') || '';
    if (type.includes('application/json')) data = await response.json();
    else data = await response.text();
  }
  return { response, data, status: response.status };
}

async function visit(publicId, { ip, ua, lang = 'ru-RU,ru;q=0.9', referer, query = '', method = 'GET' }) {
  const headers = {};
  if (ip) headers['X-Forwarded-For'] = ip;
  if (ua !== undefined) headers['User-Agent'] = ua;
  if (lang) headers['Accept-Language'] = lang;
  if (referer) headers.Referer = referer;
  return fetch(`${base}/c/${publicId}${query}`, { method, headers, redirect: 'manual' });
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'potok-api-'));
  const config = loadConfig(
    {
      DB_PATH: path.join(tmpDir, 'test.db'),
      ADMIN_PASSWORD: 'test-password-123',
      TRUST_PROXY: 'true',
      TIMEZONE: 'UTC',
      COOKIE_SECURE: 'false',
      HOST: '127.0.0.1',
      PORT: '0',
    },
    tmpDir,
  );
  app = createApplication({ config });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await app.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('health check and API authentication guard', async () => {
  const health = await api('/health', { auth: false });
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);

  const unauth = await api('/api/campaigns', { auth: false });
  assert.equal(unauth.status, 401);

  const noHeader = await api('/api/login', {
    auth: false,
    method: 'POST',
    body: { password: 'test-password-123' },
    serviceHeader: false,
  });
  assert.equal(noHeader.status, 403);

  const wrong = await api('/api/login', {
    auth: false,
    method: 'POST',
    body: { password: 'wrong-password' },
  });
  assert.equal(wrong.status, 401);

  const login = await api('/api/login', {
    auth: false,
    method: 'POST',
    body: { password: 'test-password-123' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.role, 'admin');
  const setCookies = login.response.headers.getSetCookie();
  assert.ok(setCookies.length >= 1);
  const setCookie = setCookies[0];
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.doesNotMatch(setCookie, /Secure/);
  cookie = setCookie.split(';')[0];
  assert.match(cookie, /^potok_session=/);

  const me = await api('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.role, 'admin');

  const meta = await api('/api/meta');
  assert.equal(meta.status, 200);
  assert.ok(meta.data.countries.some((item) => item.code === 'RU'));
  assert.ok(meta.data.countries.length >= 240);
  assert.ok(meta.data.devices.some((item) => item.value === 'mobile'));
});

test('campaign validation returns readable errors', async () => {
  const res = await api('/api/campaigns', {
    method: 'POST',
    body: { name: '', defaultUrl: 'not-a-url', rules: [] },
  });
  assert.equal(res.status, 422);
  assert.equal(res.data.details[0].path, 'name');
  assert.ok(res.data.details.some((item) => item.path === 'defaultUrl'));

  const badRule = await api('/api/campaigns', {
    method: 'POST',
    body: {
      name: 'Bad rule',
      defaultUrl: 'https://example.com/',
      rules: [
        {
          title: 'X',
          url: 'javascript:alert(1)',
          conditions: { countries: ['ru', 'USA'], devices: ['toaster'] },
        },
      ],
    },
  });
  assert.equal(badRule.status, 422);
  assert.ok(badRule.data.details.some((item) => item.path === 'rules.0.url'));
  assert.ok(badRule.data.details.some((item) => item.path === 'rules.0.conditions.countries'));
  assert.ok(badRule.data.details.some((item) => item.path === 'rules.0.conditions.devices'));

  const badParams = await api('/api/campaigns', {
    method: 'POST',
    body: {
      name: 'Bad params',
      defaultUrl: 'https://example.com/',
      rules: [
        {
          title: 'X',
          url: 'https://example.com/x',
          conditions: { queryParams: [{ name: 'bad name!', value: '1' }, { name: '', value: '' }] },
        },
      ],
    },
  });
  assert.equal(badParams.status, 422);
  assert.ok(badParams.data.details.some((item) => item.path === 'rules.0.conditions.queryParams'));

  const badJson = await fetch(`${base}/api/campaigns`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'X-Requested-With': 'potok',
      'Content-Type': 'application/json',
    },
    body: '{broken',
  });
  assert.equal(badJson.status, 400);

  const list = await api('/api/campaigns');
  assert.equal(list.data.items.length, 0);
});

test('create campaign and list it', async () => {
  const payload = {
    name: 'Тестовая кампания',
    status: 'active',
    defaultUrl: 'https://default.example/offer?click={click_id}',
    rules: [
      {
        id: 'r_ru_mobile',
        title: 'RU mobile',
        url: 'https://ru-mobile.example/offer?click={click_id}&sub={param.sub1}&cc={country}&ref={referrer}',
        conditions: { countries: ['RU'], devices: ['mobile'] },
      },
      {
        id: '',
        title: 'Not RU desktop',
        url: 'https://not-ru.example/?cc={country}',
        conditions: { countryMode: 'exclude', countries: ['RU'], devices: ['desktop'] },
      },
      {
        id: 'r_bots',
        title: 'Боты',
        url: 'https://bots.example/?id={click_id}',
        conditions: { devices: ['bot'] },
      },
    ],
  };
  const res = await api('/api/campaigns', { method: 'POST', body: payload });
  assert.equal(res.status, 201);
  campaign = res.data.campaign;
  assert.equal(campaign.name, payload.name);
  assert.equal(campaign.status, 'active');
  assert.match(campaign.publicId, /^[A-Za-z0-9_-]{8}$/);
  assert.equal(campaign.publicUrl, `${base}/c/${campaign.publicId}`);
  assert.equal(campaign.rules.length, 3);
  assert.ok(campaign.rules[1].id, 'missing rule id should be generated');
  assert.match(campaign.rules[1].id, /^r_[a-f0-9]{10}$/);
  assert.deepEqual(campaign.rules[0].conditions, {
    countryMode: 'include',
    countries: ['RU'],
    devices: ['mobile'],
    os: [],
    browsers: [],
    languages: [],
    referrerContains: [],
    queryParams: [],
  });

  const list = await api('/api/campaigns');
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 1);
  const item = list.data.items[0];
  assert.equal(item.id, campaign.id);
  assert.equal(item.clicksTotal, 0);
  assert.equal(item.uniqueTotal, 0);
  assert.equal(item.clicksToday, 0);
  assert.equal(item.rulesCount, 3);
  assert.equal(item.rules, undefined);
});

test('public campaign URL redirects by rules and records clicks', async () => {
  // 1. RU + mobile -> first rule
  const first = await visit(campaign.publicId, {
    ip: '77.88.55.88',
    ua: UA_ANDROID,
    referer: 'https://yandex.ru/search?text=test',
    query: '?sub1=hello%20world&utm_source=test',
  });
  assert.equal(first.status, 302);
  assert.equal(first.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
  const loc1 = first.headers.get('location');
  assert.match(loc1, /^https:\/\/ru-mobile\.example\/offer\?click=[a-f0-9]{16}&sub=hello%20world&cc=RU&ref=https%3A%2F%2Fyandex\.ru%2Fsearch%3Ftext%3Dtest$/);
  assert.match(await first.text(), /ru-mobile\.example/);

  // 2. US + desktop -> second rule (exclude RU)
  const second = await visit(campaign.publicId, { ip: '8.8.8.8', ua: UA_WIN_CHROME });
  assert.equal(second.status, 302);
  assert.equal(second.headers.get('location'), 'https://not-ru.example/?cc=US');

  // 3. RU + desktop -> default URL
  const third = await visit(campaign.publicId, { ip: '77.88.55.88', ua: UA_WIN_FIREFOX });
  assert.equal(third.status, 302);
  const loc3 = third.headers.get('location');
  assert.match(loc3, /^https:\/\/default\.example\/offer\?click=[a-f0-9]{16}$/);

  // 4. RU + another mobile visitor -> first rule
  const fourth = await visit(campaign.publicId, { ip: '5.255.255.5', ua: UA_IPHONE });
  assert.equal(fourth.status, 302);
  assert.match(fourth.headers.get('location'), /^https:\/\/ru-mobile\.example\//);
  assert.match(fourth.headers.get('location'), /cc=RU/);

  // 5. Same visitor as #1 -> first rule, not a new unique visitor
  const fifth = await visit(campaign.publicId, {
    ip: '77.88.55.88',
    ua: UA_ANDROID,
    referer: 'https://yandex.ru/search?text=test',
  });
  assert.equal(fifth.status, 302);
  assert.match(fifth.headers.get('location'), /^https:\/\/ru-mobile\.example\//);
  assert.match(fifth.headers.get('location'), /sub=&cc=RU/);

  // 6. curl bot from the US -> bot rule has lower priority than US desktop rule
  const sixth = await visit(campaign.publicId, { ip: '8.8.8.8', ua: 'curl/8.7.1' });
  assert.equal(sixth.status, 302);
  assert.match(sixth.headers.get('location'), /^https:\/\/bots\.example\/\?id=[a-f0-9]{16}$/);

  // HEAD requests are redirected but never counted
  const before = await api(`/api/campaigns/${campaign.id}`);
  clicksTotalBeforeHead = before.data.stats.allTimeClicks;
  assert.equal(clicksTotalBeforeHead, 6);
  const head = await visit(campaign.publicId, { ip: '77.88.55.88', ua: UA_ANDROID, method: 'HEAD' });
  assert.equal(head.status, 302);
  const afterHead = await api(`/api/campaigns/${campaign.id}`);
  assert.equal(afterHead.data.stats.allTimeClicks, 6);

  // Unsupported methods are rejected
  const post = await visit(campaign.publicId, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
});

test('overview aggregates traffic and geography', async () => {
  const res = await api('/api/overview?days=14');
  assert.equal(res.status, 200);
  const data = res.data;
  assert.equal(data.period.days, 14);
  assert.equal(data.period.today, data.period.to);
  assert.equal(data.totals.clicks, 6);
  assert.equal(data.totals.unique, 5);
  assert.equal(data.totals.todayClicks, 6);
  assert.equal(data.totals.activeCampaigns, 1);
  assert.equal(data.totals.totalCampaigns, 1);
  assert.equal(data.previous.clicks, 0);
  assert.equal(data.previous.unique, 0);

  assert.equal(data.series.length, 14);
  assert.equal(data.series.reduce((sum, day) => sum + day.clicks, 0), 6);
  assert.equal(data.series.at(-1).day, data.period.today);
  assert.equal(data.series.at(-1).clicks, 6);
  assert.equal(data.series.at(-1).unique, 5);

  assert.deepEqual(data.countries, [
    { country: 'RU', clicks: 4, unique: 3 },
    { country: 'US', clicks: 2, unique: 2 },
  ]);
  assert.deepEqual(data.devices, [
    { device: 'mobile', clicks: 3 },
    { device: 'desktop', clicks: 2 },
    { device: 'bot', clicks: 1 },
  ]);
  assert.equal(data.campaigns.length, 1);
  assert.equal(data.campaigns[0].id, campaign.id);
  assert.equal(data.campaigns[0].clicks, 6);
  assert.equal(data.campaigns[0].unique, 5);

  assert.equal(data.recent.length, 6);
  const newest = data.recent[0];
  assert.equal(newest.campaignId, campaign.id);
  assert.equal(newest.campaignName, campaign.name);
  assert.equal(newest.ruleLabel, 'Боты');
  assert.equal(newest.device, 'bot');
  assert.equal(newest.country, 'US');
  assert.match(newest.destinationUrl, /^https:\/\/bots\.example\//);
  assert.equal(newest.os, 'Other');
  assert.equal(newest.browser, 'Other');

  const week = await api('/api/overview?days=7');
  assert.equal(week.data.series.length, 7);
  assert.equal(week.data.totals.clicks, 6);
  const ninety = await api('/api/overview?days=90');
  assert.equal(ninety.data.series.length, 90);
  // Invalid period falls back to the default of 14 days
  const fallback = await api('/api/overview?days=oops');
  assert.equal(fallback.data.period.days, 14);
  assert.equal(fallback.data.totals.clicks, 6);
});

test('campaign detail returns statistics, breakdowns and paginated clicks', async () => {
  const res = await api(`/api/campaigns/${campaign.id}?days=30`);
  assert.equal(res.status, 200);
  const { campaign: detailCampaign, stats, clicks } = res.data;
  assert.equal(detailCampaign.id, campaign.id);
  assert.equal(detailCampaign.rules.length, 3);
  assert.equal(detailCampaign.publicUrl, `${base}/c/${detailCampaign.publicId}`);

  assert.equal(stats.period.days, 30);
  assert.equal(stats.clicks, 6);
  assert.equal(stats.unique, 5);
  assert.equal(stats.allTimeClicks, 6);
  assert.equal(stats.allTimeUnique, 5);
  assert.equal(stats.todayClicks, 6);
  assert.equal(stats.previous.clicks, 0);
  assert.equal(stats.series.length, 30);
  assert.equal(stats.series.reduce((sum, day) => sum + day.clicks, 0), 6);

  assert.deepEqual(stats.countries, [
    { country: 'RU', clicks: 4, unique: 3 },
    { country: 'US', clicks: 2, unique: 2 },
  ]);
  assert.deepEqual(stats.devices, [
    { device: 'mobile', clicks: 3 },
    { device: 'desktop', clicks: 2 },
    { device: 'bot', clicks: 1 },
  ]);
  assert.deepEqual(stats.browsers, [
    { browser: 'Chrome', clicks: 3 },
    { browser: 'Firefox', clicks: 1 },
    { browser: 'Other', clicks: 1 },
    { browser: 'Safari', clicks: 1 },
  ]);
  assert.deepEqual(stats.os, [
    { os: 'Android', clicks: 2 },
    { os: 'Windows', clicks: 2 },
    { os: 'Other', clicks: 1 },
    { os: 'iOS', clicks: 1 },
  ]);
  const ruleCounts = Object.fromEntries(stats.rules.map((item) => [item.label, item.clicks]));
  assert.deepEqual(ruleCounts, {
    'RU mobile': 3,
    'Not RU desktop': 1,
    'Боты': 1,
    'По умолчанию': 1,
  });

  assert.equal(clicks.total, 6);
  assert.equal(clicks.page, 1);
  assert.equal(clicks.limit, 20);
  assert.equal(clicks.items.length, 6);
  assert.equal(clicks.items[0].ruleLabel, 'Боты');
  const defaultClick = clicks.items.find((item) => item.ruleId === 'default');
  assert.ok(defaultClick);
  assert.equal(defaultClick.ruleLabel, 'По умолчанию');
  assert.match(defaultClick.destinationUrl, /^https:\/\/default\.example\/offer\?click=[a-f0-9]{16}$/);
  const ruClick = clicks.items.find((item) => item.ruleId === 'r_ru_mobile');
  assert.ok(ruClick);
  assert.equal(ruClick.language, 'ru');
  assert.equal(ruClick.referrer, 'https://yandex.ru/search?text=test');
  assert.equal(ruClick.country, 'RU');
  assert.equal(ruClick.device, 'mobile');
  assert.equal(ruClick.os, 'Android');
  assert.equal(ruClick.browser, 'Chrome');

  const page2 = await api(`/api/campaigns/${campaign.id}/clicks?days=30&page=2&limit=2`);
  assert.equal(page2.status, 200);
  assert.equal(page2.data.total, 6);
  assert.equal(page2.data.page, 2);
  assert.equal(page2.data.limit, 2);
  assert.equal(page2.data.items.length, 2);
  assert.equal(page2.data.items[0].id, clicks.items[2].id);
  assert.equal(page2.data.items[1].id, clicks.items[3].id);

  const page4 = await api(`/api/campaigns/${campaign.id}/clicks?days=30&page=4&limit=2`);
  assert.equal(page4.data.items.length, 0);
  assert.equal(page4.data.total, 6);

  const weekDetail = await api(`/api/campaigns/${campaign.id}?days=7`);
  assert.equal(weekDetail.data.stats.series.length, 7);
  assert.equal(weekDetail.data.stats.clicks, 6);
});

test('pausing a campaign stops redirects and resumes cleanly', async () => {
  const pause = await api(`/api/campaigns/${campaign.id}/status`, {
    method: 'PATCH',
    body: { status: 'paused' },
  });
  assert.equal(pause.status, 200);
  assert.equal(pause.data.campaign.status, 'paused');

  const blocked = await visit(campaign.publicId, { ip: '77.88.55.88', ua: UA_ANDROID });
  assert.equal(blocked.status, 404);
  const text = await blocked.text();
  assert.match(text, /Кампания недоступна/);

  const pausedDetail = await api(`/api/campaigns/${campaign.id}`);
  assert.equal(pausedDetail.data.campaign.status, 'paused');
  assert.equal(pausedDetail.data.stats.allTimeClicks, 6);

  const badStatus = await api(`/api/campaigns/${campaign.id}/status`, {
    method: 'PATCH',
    body: { status: 'deleted' },
  });
  assert.equal(badStatus.status, 422);

  const resume = await api(`/api/campaigns/${campaign.id}/status`, {
    method: 'PATCH',
    body: { status: 'active' },
  });
  assert.equal(resume.data.campaign.status, 'active');
  const allowed = await visit(campaign.publicId, { ip: '77.88.55.88', ua: UA_ANDROID });
  assert.equal(allowed.status, 302);
  const afterResume = await api(`/api/campaigns/${campaign.id}`);
  assert.equal(afterResume.data.stats.allTimeClicks, 7);
  assert.equal(afterResume.data.stats.unique, 5);
});

test('updating a campaign keeps historical stats and relabels existing rule ids', async () => {
  const detail = await api(`/api/campaigns/${campaign.id}?days=30`);
  const current = detail.data.campaign;

  const updatedPayload = {
    name: 'Обновлённая кампания',
    status: 'active',
    defaultUrl: 'https://default-new.example/landing',
    rules: [
      {
        id: 'r_ru_mobile',
        title: 'Россия — смартфоны',
        url: 'https://ru-new.example/?c={country}',
        conditions: { countries: ['RU'], devices: ['mobile', 'tablet'] },
      },
    ],
  };

  const invalid = await api(`/api/campaigns/${campaign.id}`, {
    method: 'PUT',
    body: { ...updatedPayload, name: '' },
  });
  assert.equal(invalid.status, 422);

  const update = await api(`/api/campaigns/${campaign.id}`, { method: 'PUT', body: updatedPayload });
  assert.equal(update.status, 200);
  const updated = update.data.campaign;
  assert.equal(updated.name, 'Обновлённая кампания');
  assert.equal(updated.publicId, current.publicId, 'public id must stay stable');
  assert.equal(updated.createdAt, current.createdAt);
  assert.ok(updated.updatedAt >= current.updatedAt);
  assert.equal(updated.rules.length, 1);

  const after = await api(`/api/campaigns/${campaign.id}?days=30`);
  assert.equal(after.data.stats.allTimeClicks, 7);
  const ruleCounts = Object.fromEntries(after.data.stats.rules.map((item) => [item.label, item.clicks]));
  assert.equal(ruleCounts['Россия — смартфоны'], 4, 'clicks of the kept rule should use its new title');
  assert.equal(ruleCounts['Боты'], 1, 'deleted rule keeps the snapshot title');
  assert.equal(ruleCounts['Not RU desktop'], 1, 'deleted rule keeps the snapshot title');
  assert.equal(ruleCounts['По умолчанию'], 1);
  assert.equal(after.data.stats.rules.some((item) => item.label === 'RU mobile'), false);

  // New rules are applied to new clicks
  const redirect = await visit(current.publicId, { ip: '5.255.255.5', ua: UA_IPHONE });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), 'https://ru-new.example/?c=RU');

  // A desktop visitor from the US no longer matches removed rules -> new default URL
  const fallback = await visit(current.publicId, { ip: '8.8.8.8', ua: UA_WIN_CHROME });
  assert.equal(fallback.status, 302);
  assert.equal(fallback.headers.get('location'), 'https://default-new.example/landing');

  const list = await api('/api/campaigns');
  assert.equal(list.data.items[0].name, 'Обновлённая кампания');
  assert.equal(list.data.items[0].rulesCount, 1);
  assert.equal(list.data.items[0].clicksTotal, 9);
});

test('deleting a campaign removes its redirect and statistics', async () => {
  const del = await api(`/api/campaigns/${campaign.id}`, { method: 'DELETE' });
  assert.equal(del.status, 204);

  const missing = await api(`/api/campaigns/${campaign.id}`);
  assert.equal(missing.status, 404);

  const gone = await visit(campaign.publicId, { ip: '77.88.55.88', ua: UA_ANDROID });
  assert.equal(gone.status, 404);
  assert.match(await gone.text(), /Кампания не найдена/);

  const list = await api('/api/campaigns');
  assert.equal(list.data.items.length, 0);

  const overview = await api('/api/overview?days=14');
  assert.equal(overview.data.totals.clicks, 0);
  assert.equal(overview.data.totals.unique, 0);
  assert.equal(overview.data.totals.totalCampaigns, 0);
  assert.equal(overview.data.campaigns.length, 0);
  assert.equal(overview.data.recent.length, 0);
  assert.deepEqual(overview.data.countries, []);
  assert.deepEqual(overview.data.devices, []);
  assert.equal(overview.data.series.length, 14);
  assert.ok(overview.data.series.every((day) => day.clicks === 0));
});

test('logout invalidates the session and login is rate limited', async () => {
  const logout = await api('/api/logout', { method: 'POST', body: {} });
  assert.equal(logout.status, 200);
  const cleared = logout.response.headers.getSetCookie()[0];
  assert.match(cleared, /Max-Age=0/);

  const me = await api('/api/me');
  assert.equal(me.status, 401);

  // The old cookie must be useless even if a client ignores Set-Cookie.
  const withOldCookie = await api('/api/me', { auth: false, headers: { Cookie: cookie } });
  assert.equal(withOldCookie.status, 401);

  let lastStatus = 0;
  let lastData = null;
  for (let i = 0; i < 8; i += 1) {
    const attempt = await api('/api/login', {
      auth: false,
      method: 'POST',
      body: { password: 'wrong-password' },
    });
    lastStatus = attempt.status;
    lastData = attempt.data;
  }
  assert.equal(lastStatus, 401);
  assert.equal(lastData.error, 'Неверный пароль');

  const limited = await api('/api/login', {
    auth: false,
    method: 'POST',
    body: { password: 'test-password-123' },
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.response.headers.get('retry-after')) > 0);
  assert.match(limited.data.error, /Слишком много попыток/);
});

test('queryParams condition redirects by GET parameters of the campaign link', async () => {
  // The previous test rate-limited the test IP, so use another one for a fresh login.
  const login = await api('/api/login', {
    auth: false,
    method: 'POST',
    headers: { 'X-Forwarded-For': '203.0.113.9' },
    body: { password: 'test-password-123' },
  });
  assert.equal(login.status, 200);
  cookie = login.response.headers.getSetCookie()[0].split(';')[0];

  const created = await api('/api/campaigns', {
    method: 'POST',
    body: {
      name: 'Кампания с GET-условием',
      status: 'active',
      defaultUrl: 'https://default.example/landing',
      rules: [
        {
          title: 'Промо из Яндекса',
          url: 'https://promo.example/offer?src={param.utm_source}',
          conditions: { queryParams: [{ name: 'utm_source', value: 'yandex' }, { name: 'sub1', value: '' }] },
        },
      ],
    },
  });
  assert.equal(created.status, 201);
  const custom = created.data.campaign;
  assert.deepEqual(custom.rules[0].conditions.queryParams, [
    { name: 'utm_source', value: 'yandex' },
    { name: 'sub1', value: '' },
  ]);

  const matched = await visit(custom.publicId, {
    ip: '77.88.55.88',
    ua: UA_ANDROID,
    query: '?utm_source=yandex&sub1=abc',
  });
  assert.equal(matched.status, 302);
  assert.equal(matched.headers.get('location'), 'https://promo.example/offer?src=yandex');

  const wrongValue = await visit(custom.publicId, {
    ip: '77.88.55.88',
    ua: UA_ANDROID,
    query: '?utm_source=google&sub1=abc',
  });
  assert.equal(wrongValue.status, 302);
  assert.equal(wrongValue.headers.get('location'), 'https://default.example/landing');

  const missingParam = await visit(custom.publicId, {
    ip: '77.88.55.88',
    ua: UA_ANDROID,
    query: '?utm_source=yandex',
  });
  assert.equal(missingParam.status, 302);
  assert.equal(missingParam.headers.get('location'), 'https://default.example/landing');

  const removed = await api(`/api/campaigns/${custom.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
});
