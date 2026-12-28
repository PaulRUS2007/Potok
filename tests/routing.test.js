import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyMacros,
  emptyConditions,
  normalizeLanguageTokens,
  resolveRoute,
  ruleMatches,
  ruleTitle,
  validateDestinationUrl,
} from '../public/assets/routing.js';

test('empty conditions match any visitor', () => {
  assert.equal(ruleMatches(emptyConditions(), {}), true);
  assert.equal(ruleMatches(undefined, { country: 'RU' }), true);
});

test('country include and exclude modes', () => {
  const include = { ...emptyConditions(), countries: ['RU', 'KZ'] };
  assert.equal(ruleMatches(include, { country: 'RU' }), true);
  assert.equal(ruleMatches(include, { country: 'KZ' }), true);
  assert.equal(ruleMatches(include, { country: 'US' }), false);
  assert.equal(ruleMatches(include, { country: null }), false);

  const exclude = { ...emptyConditions(), countryMode: 'exclude', countries: ['US'] };
  assert.equal(ruleMatches(exclude, { country: 'RU' }), true);
  assert.equal(ruleMatches(exclude, { country: null }), true);
  assert.equal(ruleMatches(exclude, { country: 'US' }), false);
});

test('all selected conditions must match (AND)', () => {
  const conditions = {
    countryMode: 'include',
    countries: ['RU'],
    devices: ['mobile', 'tablet'],
    os: ['Android', 'iOS'],
    browsers: ['Chrome', 'Yandex', 'Safari'],
    languages: ['ru'],
    referrerContains: ['yandex.', 'google.'],
  };
  const base = {
    country: 'RU',
    device: 'mobile',
    os: 'Android',
    browser: 'Chrome',
    language: 'ru',
    referrer: 'https://yandex.ru/search?q=test',
  };
  assert.equal(ruleMatches(conditions, base), true);
  assert.equal(ruleMatches(conditions, { ...base, country: 'US' }), false);
  assert.equal(ruleMatches(conditions, { ...base, device: 'desktop' }), false);
  assert.equal(ruleMatches(conditions, { ...base, os: 'iOS', browser: 'Safari' }), true);
  assert.equal(ruleMatches(conditions, { ...base, browser: 'Opera' }), false);
  assert.equal(ruleMatches(conditions, { ...base, language: 'en' }), false);
  assert.equal(ruleMatches(conditions, { ...base, referrer: '' }), false);
  assert.equal(ruleMatches(conditions, { ...base, referrer: null }), false);
  assert.equal(ruleMatches(conditions, { ...base, referrer: 'https://google.com/search' }), true);
});

test('queryParams condition matches GET parameters of the campaign link', () => {
  const byName = { ...emptyConditions(), queryParams: [{ name: 'utm_source', value: 'yandex' }] };
  assert.equal(ruleMatches(byName, { params: { utm_source: 'yandex' } }), true);
  assert.equal(ruleMatches(byName, { params: { utm_source: 'google' } }), false);
  assert.equal(ruleMatches(byName, { params: {} }), false);
  assert.equal(ruleMatches(byName, {}), false);
  assert.equal(ruleMatches(byName, { params: null }), false);

  // Без значения достаточно наличия параметра.
  const presence = { ...emptyConditions(), queryParams: [{ name: 'sub1', value: '' }] };
  assert.equal(ruleMatches(presence, { params: { sub1: 'anything' } }), true);
  assert.equal(ruleMatches(presence, { params: { sub1: '' } }), true);
  assert.equal(ruleMatches(presence, { params: { other: 'x' } }), false);

  // Одно имя с разными значениями — по ИЛИ, разные имена — по И.
  const combined = {
    ...emptyConditions(),
    queryParams: [
      { name: 'utm_source', value: 'yandex' },
      { name: 'utm_source', value: 'google' },
      { name: 'sub1', value: 'vip' },
    ],
  };
  assert.equal(ruleMatches(combined, { params: { utm_source: 'google', sub1: 'vip' } }), true);
  assert.equal(ruleMatches(combined, { params: { utm_source: 'yandex', sub1: 'vip' } }), true);
  assert.equal(ruleMatches(combined, { params: { utm_source: 'bing', sub1: 'vip' } }), false);
  assert.equal(ruleMatches(combined, { params: { utm_source: 'google', sub1: 'other' } }), false);

  // Значение сравнивается точно, с учётом регистра.
  const exact = { ...emptyConditions(), queryParams: [{ name: 'promo', value: 'VIP' }] };
  assert.equal(ruleMatches(exact, { params: { promo: 'VIP' } }), true);
  assert.equal(ruleMatches(exact, { params: { promo: 'vip' } }), false);
});

test('resolveRoute returns first matching rule and falls back to default URL', () => {
  const campaign = {
    defaultUrl: 'https://default.example/offer',
    rules: [
      {
        id: 'r_ru_mobile',
        title: 'RU mobile',
        url: 'https://ru-mobile.example/?c={country}&d={device}',
        conditions: { ...emptyConditions(), countries: ['RU'], devices: ['mobile'] },
      },
      {
        id: 'r_ru',
        title: '',
        url: 'https://ru.example/',
        conditions: { ...emptyConditions(), countries: ['RU'] },
      },
      {
        id: 'r_except_us',
        title: 'Not US',
        url: 'https://not-us.example/',
        conditions: { ...emptyConditions(), countryMode: 'exclude', countries: ['US'] },
      },
    ],
  };

  const mobileRu = resolveRoute(campaign, { country: 'RU', device: 'mobile' });
  assert.equal(mobileRu.matched, true);
  assert.equal(mobileRu.ruleId, 'r_ru_mobile');
  assert.equal(mobileRu.ruleTitle, 'RU mobile');
  assert.equal(mobileRu.destination, 'https://ru-mobile.example/?c=RU&d=mobile');

  const desktopRu = resolveRoute(campaign, { country: 'RU', device: 'desktop' });
  assert.equal(desktopRu.ruleId, 'r_ru');
  assert.equal(desktopRu.ruleTitle, 'Правило 2');
  assert.equal(desktopRu.destination, 'https://ru.example/');

  const us = resolveRoute(campaign, { country: 'US', device: 'mobile' });
  assert.equal(us.matched, false);
  assert.equal(us.ruleId, 'default');
  assert.equal(us.ruleTitle, 'По умолчанию');
  assert.equal(us.destination, 'https://default.example/offer');
});

test('applyMacros encodes values and keeps unknown macros intact', () => {
  const ctx = {
    clickId: 'abc123',
    campaignId: 'pub01',
    country: 'RU',
    device: 'mobile',
    os: 'Android',
    browser: 'Chrome',
    language: 'ru',
    referrer: 'https://ya.ru/?q=a b',
    params: { sub1: 'hello world', empty: '', 'x.y': 'ok' },
  };
  const result = applyMacros(
    'https://x.example/p?click={click_id}&cid={campaign_id}&cc={country}&d={device}&os={os}&b={browser}&l={lang}&ref={referrer}&s={param.sub1}&e={param.empty}&m={param.missing}&dot={param.x.y}&unknown={foo}',
    ctx,
  );
  assert.equal(
    result,
    'https://x.example/p?click=abc123&cid=pub01&cc=RU&d=mobile&os=Android&b=Chrome&l=ru&ref=https%3A%2F%2Fya.ru%2F%3Fq%3Da%20b&s=hello%20world&e=&m=&dot=ok&unknown={foo}',
  );
});

test('applyMacros handles missing context safely', () => {
  assert.equal(applyMacros('https://x.example/{country}/{param.a}', {}), 'https://x.example//');
  assert.equal(applyMacros('', {}), '');
  assert.equal(applyMacros(null, {}), '');
});

test('validateDestinationUrl accepts http(s) URLs with macros outside hostname', () => {
  assert.equal(validateDestinationUrl('https://example.com/path?x=1#hash'), true);
  assert.equal(validateDestinationUrl('http://example.com:8080/a'), true);
  assert.equal(validateDestinationUrl('https://example.com/?sub={param.sub1}&click={click_id}'), true);
  assert.equal(validateDestinationUrl('https://example.com/{country}/landing'), true);
  assert.equal(validateDestinationUrl('  https://example.com/  '), true);
  assert.equal(validateDestinationUrl('https://пример.рф/путь'), true);
});

test('validateDestinationUrl rejects unsafe or malformed URLs', () => {
  for (const value of [
    '',
    '   ',
    'example.com',
    'ftp://example.com/file',
    'javascript:alert(1)',
    'data:text/html,hello',
    'https://',
    'https:///path',
    'https://exa mple.com/',
    'https://example.com/a b',
    'https://{param.host}.example.com/',
    'https://example.com\n/evil',
    null,
    123,
    `https://example.com/${'a'.repeat(2100)}`,
  ]) {
    assert.equal(validateDestinationUrl(value), false, `expected invalid: ${String(value).slice(0, 60)}`);
  }
});

test('ruleTitle and normalizeLanguageTokens helpers', () => {
  assert.equal(ruleTitle({ title: '  Named  ' }, 0), 'Named');
  assert.equal(ruleTitle({ title: '' }, 4), 'Правило 5');
  assert.deepEqual(normalizeLanguageTokens('ru-RU, en, EN, de_DE, english, 12, fr'), ['ru', 'en', 'de', 'fr']);
});
