import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getClientIp,
  normalizeIp,
  parseLanguage,
  parseUserAgent,
  sanitizeReferrer,
} from '../server/request-meta.js';
import { lookupCountry } from '../server/geo.js';
import { getMeta } from '../server/meta.js';

test('normalizeIp handles IPv4, IPv6, mapped and bracketed addresses', () => {
  assert.equal(normalizeIp('77.88.55.88'), '77.88.55.88');
  assert.equal(normalizeIp(' 77.88.55.88 '), '77.88.55.88');
  assert.equal(normalizeIp('::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(normalizeIp('::FFFF:10.0.0.1'), '10.0.0.1');
  assert.equal(normalizeIp('2A02:6B8::2:242'), '2a02:6b8::2:242');
  assert.equal(normalizeIp('[2a02:6b8::2:242]:443'), '2a02:6b8::2:242');
  assert.equal(normalizeIp('77.88.55.88:12345'), '77.88.55.88');
  assert.equal(normalizeIp('fe80::1%eth0'), 'fe80::1');
  assert.equal(normalizeIp('not-an-ip'), '');
  assert.equal(normalizeIp(''), '');
  assert.equal(normalizeIp(null), '');
});

test('getClientIp respects TRUST_PROXY', () => {
  const req = {
    headers: {
      'x-forwarded-for': '203.0.113.9, 10.0.0.1',
      'x-real-ip': '198.51.100.7',
    },
    socket: { remoteAddress: '127.0.0.1' },
  };
  assert.equal(getClientIp(req, false), '127.0.0.1');
  assert.equal(getClientIp(req, true), '203.0.113.9');

  const cfReq = {
    headers: { 'cf-connecting-ip': '198.51.100.20', 'x-forwarded-for': '203.0.113.9' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  assert.equal(getClientIp(cfReq, true), '198.51.100.20');

  const garbage = {
    headers: { 'x-forwarded-for': 'nonsense, 203.0.113.10' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  assert.equal(getClientIp(garbage, true), '203.0.113.10');

  const ipv6 = {
    headers: {},
    socket: { remoteAddress: '::ffff:127.0.0.1' },
  };
  assert.equal(getClientIp(ipv6, true), '127.0.0.1');
});

test('parseUserAgent detects device, OS and browser', () => {
  const iphone =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  assert.deepEqual(
    { ...parseUserAgent(iphone), isBot: undefined },
    { device: 'mobile', os: 'iOS', browser: 'Safari', isBot: undefined },
  );

  const androidChrome =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
  const android = parseUserAgent(androidChrome);
  assert.equal(android.device, 'mobile');
  assert.equal(android.os, 'Android');
  assert.equal(android.browser, 'Chrome');
  assert.equal(android.isBot, false);

  const ipad =
    'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const tablet = parseUserAgent(ipad);
  assert.equal(tablet.device, 'tablet');
  assert.equal(tablet.os, 'iOS');
  assert.equal(tablet.browser, 'Safari');

  const androidTablet =
    'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
  const tab = parseUserAgent(androidTablet);
  assert.equal(tab.device, 'tablet');
  assert.equal(tab.browser, 'Chrome');

  const windowsEdge =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0';
  const edge = parseUserAgent(windowsEdge);
  assert.equal(edge.device, 'desktop');
  assert.equal(edge.os, 'Windows');
  assert.equal(edge.browser, 'Edge');

  const macYandex =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 YaBrowser/24.6.0.0 Safari/537.36';
  const yandex = parseUserAgent(macYandex);
  assert.equal(yandex.device, 'desktop');
  assert.equal(yandex.os, 'macOS');
  assert.equal(yandex.browser, 'Yandex');

  const linuxFirefox = 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0';
  const firefox = parseUserAgent(linuxFirefox);
  assert.equal(firefox.os, 'Linux');
  assert.equal(firefox.browser, 'Firefox');
  assert.equal(firefox.device, 'desktop');

  const opera =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 OPR/111.0.0.0';
  assert.equal(parseUserAgent(opera).browser, 'Opera');

  const noUa = parseUserAgent('');
  assert.equal(noUa.device, 'bot');
  assert.equal(noUa.isBot, true);
});

test('parseUserAgent detects bots and scripts', () => {
  const googlebot =
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
  const bot = parseUserAgent(googlebot);
  assert.equal(bot.device, 'bot');
  assert.equal(bot.isBot, true);

  const curl = parseUserAgent('curl/8.7.1');
  assert.equal(curl.device, 'bot');
  assert.equal(curl.isBot, true);

  const telegram = parseUserAgent('TelegramBot (like TwitterBot)');
  assert.equal(telegram.device, 'bot');

  // CUBOT is a phone brand and must not be mistaken for a bot.
  const cubot =
    'Mozilla/5.0 (Linux; Android 13; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
  const phone = parseUserAgent(cubot);
  assert.equal(phone.isBot, false);
  assert.equal(phone.device, 'mobile');
});

test('parseLanguage picks the highest-priority supported language', () => {
  assert.equal(parseLanguage('ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7'), 'ru');
  assert.equal(parseLanguage('en-US,en;q=0.9,ru;q=0.8'), 'en');
  assert.equal(parseLanguage('de;q=0.5, fr-CA;q=0.9, en;q=0.8'), 'fr');
  assert.equal(parseLanguage('*'), '');
  assert.equal(parseLanguage('*;q=1, ru;q=0.5'), 'ru');
  assert.equal(parseLanguage('ru;q=0, en;q=0.1'), 'en');
  assert.equal(parseLanguage(''), '');
  assert.equal(parseLanguage('garbage'), '');
  assert.equal(parseLanguage(null), '');
});

test('sanitizeReferrer trims, strips control chars and caps length', () => {
  assert.equal(sanitizeReferrer('  https://example.com/a?b=1  '), 'https://example.com/a?b=1');
  assert.equal(sanitizeReferrer('https://example.com/\u0000bad\n'), 'https://example.com/bad');
  assert.equal(sanitizeReferrer(''), null);
  assert.equal(sanitizeReferrer(undefined), null);
  assert.equal(sanitizeReferrer('x'.repeat(2000)).length, 1024);
});

test('offline GeoIP lookup works for IPv4 and IPv6 in tests', () => {
  assert.equal(lookupCountry('77.88.55.88'), 'RU');
  assert.equal(lookupCountry('8.8.8.8'), 'US');
  assert.equal(lookupCountry('2a02:6b8::2:242'), 'RU');
  assert.equal(lookupCountry('2001:4860:4860::8888'), 'US');
  assert.equal(lookupCountry('127.0.0.1'), null);
  assert.equal(lookupCountry('::1'), null);
  assert.equal(lookupCountry('not-an-ip'), null);
  assert.equal(lookupCountry(''), null);
});

test('meta lists ISO countries, including Russia', () => {
  const meta = getMeta();
  assert.ok(meta.countries.length >= 240);
  assert.ok(meta.countries.some((c) => c.code === 'RU' && c.name === 'Россия'));
  assert.ok(meta.countries.some((c) => c.code === 'US' && c.name.length > 2));
  assert.deepEqual(meta.countryValues, undefined);
});
