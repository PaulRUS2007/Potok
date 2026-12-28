import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

import { openDatabase, closeDatabase, getSetting } from './db.js';
import {
  bootstrapAuth,
  createSession,
  deleteSession,
  findSession,
  verifyPassword,
} from './auth.js';
import { getMeta } from './meta.js';
import {
  createCampaign,
  deleteCampaign,
  getCampaignRowById,
  getCampaignRowByPublicId,
  insertClick,
  listCampaignRows,
  normalizeId,
  parseRules,
  serializeCampaign,
  updateCampaign,
  updateCampaignStatus,
} from './campaigns.js';
import {
  DEFAULT_CAMPAIGN_DAYS,
  DEFAULT_OVERVIEW_DAYS,
  getCampaignClicks,
  getCampaignDetail,
  getOverview,
  makePeriod,
  normalizePeriodDays,
} from './stats.js';
import { createDayKey } from './time.js';
import { normalizeCampaignPayload } from './validate.js';
import { lookupCountry } from './geo.js';
import {
  getClientIp,
  parseLanguage,
  parseUserAgent,
  sanitizeReferrer,
} from './request-meta.js';
import {
  DEFAULT_RULE_LABEL,
  resolveRoute,
} from '../public/assets/routing.js';

const COOKIE_NAME = 'potok_session';
const LOGIN_MAX_ATTEMPTS = 8;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'X-Robots-Tag': 'noindex, nofollow',
};

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

class HttpError extends Error {
  constructor(status, message, details = null, headers = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.details = details;
    this.headers = headers;
  }
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function sendJson(res, status, payload, extraHeaders = {}, headOnly = false) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  if (headOnly) res.end();
  else res.end(body);
}

function sendText(res, status, text, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = String(text);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendHtml(res, status, html, extraHeaders = {}, headOnly = false) {
  if (res.writableEnded) return;
  const body = String(html);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  if (headOnly) res.end();
  else res.end(body);
}

function errorPage(title, text) {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} — Potok</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font-family: "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, Arial, sans-serif;
    color: #111528; background: radial-gradient(1000px 500px at 50% -10%, #e9e8ff 0%, rgba(233,232,255,0) 65%), #f3f4f8; }
  .card { width: 100%; max-width: 460px; text-align: center; background: #fff; border: 1px solid #e6e8f0;
    border-radius: 24px; padding: 40px 34px 36px; box-shadow: 0 24px 60px rgba(22, 26, 56, .10); }
  .mark { width: 64px; height: 64px; margin: 0 auto 20px; border-radius: 20px; display: grid; place-items: center;
    background: linear-gradient(135deg, #7c6cff 0%, #4f46e5 100%); color: #fff; box-shadow: 0 12px 26px rgba(79,70,229,.32); }
  .brand { font-size: 12px; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; color: #7b8198; margin-bottom: 10px; }
  h1 { margin: 0 0 10px; font-size: 25px; line-height: 1.2; letter-spacing: -.02em; }
  p { margin: 0; color: #5c6378; font-size: 15px; line-height: 1.6; }
</style>
</head>
<body>
<main class="card">
  <div class="mark" aria-hidden="true">
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 12h5"/><path d="M9 12c4 0 3-6 7-6h4"/><path d="M9 12c4 0 3 6 7 6h4"/>
      <circle cx="4" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="20" cy="6" r="1.6" fill="currentColor" stroke="none"/><circle cx="20" cy="18" r="1.6" fill="currentColor" stroke="none"/>
    </svg>
  </div>
  <div class="brand">Potok</div>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(text)}</p>
</main>
</body>
</html>`;
}

function sessionCookie(token, maxAgeSeconds, secure, cookiePath = '/') {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    `Path=${cookiePath || '/'}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function createApplication({ config, geoLookup = lookupCountry }) {
  const db = openDatabase(config.dbPath);
  const authInfo = bootstrapAuth(db, config.adminPassword);
  const dayKey = createDayKey(config.timeZone);
  const visitorSecret = getSetting(db, 'visitor_secret') || '';
  const loginAttempts = new Map();
  // Приложение может работать в подкаталоге (например, BASE_PATH=/tds):
  // '' — корень домена, '/tds' — префикс без завершающего слэша.
  const basePath = config.basePath || '';
  const cookiePath = basePath || '/';

  function isSecureRequest(req) {
    if (config.cookieSecureForced) return config.cookieSecure;
    if (config.cookieSecure) return true;
    if (config.trustProxy) {
      const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      if (forwardedProto === 'https') return true;
      if (forwardedProto === 'http') return false;
    }
    return Boolean(req.socket && req.socket.encrypted);
  }

  function baseUrlFor(req) {
    if (config.publicBaseUrl) return config.publicBaseUrl;
    let proto = req.socket && req.socket.encrypted ? 'https' : 'http';
    if (config.trustProxy) {
      const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      if (forwardedProto === 'http' || forwardedProto === 'https') proto = forwardedProto;
    }
    let host = String(req.headers.host || 'localhost').trim();
    if (!/^[A-Za-z0-9.\-:[\]]+$/.test(host)) host = 'localhost';
    return `${proto}://${host}${basePath}`;
  }

  // В запросе может оказаться несколько cookie potok_session: например, после
  // переезда приложения из корня домена в подкаталог (BASE_PATH) браузер пришлёт
  // и новую cookie с Path=/tds, и старую с Path=/. Поэтому перебираем все значения,
  // а не берём только первое или последнее.
  function getSessionTokens(req) {
    const tokens = [];
    const header = req.headers.cookie;
    if (!header) return tokens;
    for (const part of String(header).split(';')) {
      const index = part.indexOf('=');
      if (index === -1) continue;
      if (part.slice(0, index).trim() !== COOKIE_NAME) continue;
      let value = part.slice(index + 1).trim();
      if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
      try {
        value = decodeURIComponent(value);
      } catch {
        // оставляем исходное значение
      }
      if (value && !tokens.includes(value)) tokens.push(value);
    }
    return tokens;
  }

  function findActiveSession(req) {
    for (const token of getSessionTokens(req)) {
      const session = findSession(db, token);
      if (session) return { token, session };
    }
    return null;
  }

  function requireAuth(req) {
    const found = findActiveSession(req);
    if (!found) throw new HttpError(401, 'Требуется авторизация');
    return found;
  }

  function assertServiceHeader(req) {
    const value = String(req.headers['x-requested-with'] || '').toLowerCase();
    if (value !== 'potok') {
      throw new HttpError(403, 'Запрос отклонён: отсутствует служебный заголовок');
    }
  }

  async function readJsonBody(req) {
    const contentType = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (contentType !== 'application/json') {
      throw new HttpError(415, 'Ожидается Content-Type: application/json');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > config.maxBodyBytes) {
        throw new HttpError(413, 'Слишком большой запрос');
      }
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw.trim()) throw new HttpError(400, 'Пустое тело запроса');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'Некорректный JSON в теле запроса');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'Ожидается JSON-объект');
    }
    return parsed;
  }

  function loginRateLimit(ip) {
    const now = Date.now();
    const record = loginAttempts.get(ip);
    if (!record || record.resetAt <= now) return 0;
    if (record.count < LOGIN_MAX_ATTEMPTS) return 0;
    return Math.max(1, Math.ceil((record.resetAt - now) / 1000));
  }

  function recordLoginFailure(ip) {
    const now = Date.now();
    const record = loginAttempts.get(ip);
    if (!record || record.resetAt <= now) {
      loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    } else {
      record.count += 1;
    }
    if (loginAttempts.size > 5000) {
      for (const [key, value] of loginAttempts) {
        if (value.resetAt <= now) loginAttempts.delete(key);
      }
    }
  }

  async function handleApi(req, res, url, method) {
    const pathname = url.pathname;
    const baseUrl = baseUrlFor(req);

    if (pathname === '/api/login') {
      if (method !== 'POST') throw new HttpError(405, 'Метод не поддерживается');
      assertServiceHeader(req);
      const ip = getClientIp(req, config.trustProxy) || 'unknown';
      const retryAfter = loginRateLimit(ip);
      if (retryAfter > 0) {
        throw new HttpError(
          429,
          `Слишком много попыток входа. Повторите через ${retryAfter} с.`,
          null,
          { 'Retry-After': String(retryAfter) },
        );
      }
      const body = await readJsonBody(req);
      const password = typeof body.password === 'string' ? body.password : '';
      const storedHash = getSetting(db, 'admin_password_hash');
      const ok = Boolean(password) && verifyPassword(password, storedHash);
      if (!ok) {
        recordLoginFailure(ip);
        throw new HttpError(401, 'Неверный пароль');
      }
      loginAttempts.delete(ip);
      const session = createSession(db, config.sessionTtlMs);
      const secure = isSecureRequest(req);
      return sendJson(
        res,
        200,
        { ok: true, user: { role: 'admin' }, expiresAt: session.expiresAt },
        { 'Set-Cookie': sessionCookie(session.token, config.sessionTtlMs / 1000, secure, cookiePath) },
      );
    }

    if (pathname === '/api/logout') {
      if (method !== 'POST') throw new HttpError(405, 'Метод не поддерживается');
      assertServiceHeader(req);
      for (const token of getSessionTokens(req)) deleteSession(db, token);
      const secure = isSecureRequest(req);
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': sessionCookie('', 0, secure, cookiePath) },
      );
    }

    if (pathname === '/api/me') {
      if (method !== 'GET') throw new HttpError(405, 'Метод не поддерживается');
      const { session } = requireAuth(req);
      return sendJson(res, 200, { user: { role: 'admin' }, expiresAt: session.expiresAt });
    }

    if (pathname === '/api/meta') {
      if (method !== 'GET') throw new HttpError(405, 'Метод не поддерживается');
      requireAuth(req);
      return sendJson(res, 200, getMeta());
    }

    if (pathname === '/api/overview') {
      if (method !== 'GET') throw new HttpError(405, 'Метод не поддерживается');
      requireAuth(req);
      const days = normalizePeriodDays(url.searchParams.get('days'), DEFAULT_OVERVIEW_DAYS);
      const data = getOverview(db, { dayKey, days, baseUrl });
      return sendJson(res, 200, data);
    }

    if (pathname === '/api/campaigns') {
      requireAuth(req);
      if (method === 'GET') {
        const rows = listCampaignRows(db, dayKey(Date.now()));
        const items = rows.map((row) => ({
          ...serializeCampaign(row, baseUrl, { includeRules: false }),
          clicksTotal: Number(row.clicks_total) || 0,
          uniqueTotal: Number(row.unique_total) || 0,
          clicksToday: Number(row.clicks_today) || 0,
        }));
        return sendJson(res, 200, { items });
      }
      if (method === 'POST') {
        assertServiceHeader(req);
        const body = await readJsonBody(req);
        const normalized = normalizeCampaignPayload(body);
        if (!normalized.valid) {
          throw new HttpError(422, normalized.errors[0].message, normalized.errors);
        }
        const row = createCampaign(db, normalized.value);
        const campaign = serializeCampaign(row, baseUrl);
        return sendJson(res, 201, { campaign }, { Location: `${basePath}/api/campaigns/${campaign.id}` });
      }
      throw new HttpError(405, 'Метод не поддерживается');
    }

    const statusMatch = /^\/api\/campaigns\/(\d+)\/status$/.exec(pathname);
    if (statusMatch) {
      requireAuth(req);
      if (method !== 'PATCH') throw new HttpError(405, 'Метод не поддерживается');
      assertServiceHeader(req);
      const id = normalizeId(statusMatch[1]);
      const existing = id ? getCampaignRowById(db, id) : null;
      if (!existing) throw new HttpError(404, 'Кампания не найдена');

      const body = await readJsonBody(req);
      if (body.status !== 'active' && body.status !== 'paused') {
        throw new HttpError(422, 'Статус должен быть active или paused');
      }
      const row = updateCampaignStatus(db, id, body.status);
      return sendJson(res, 200, { campaign: serializeCampaign(row, baseUrl) });
    }

    const clicksMatch = /^\/api\/campaigns\/(\d+)\/clicks$/.exec(pathname);
    if (clicksMatch) {
      requireAuth(req);
      if (method !== 'GET') throw new HttpError(405, 'Метод не поддерживается');
      const id = normalizeId(clicksMatch[1]);
      const row = id ? getCampaignRowById(db, id) : null;
      if (!row) throw new HttpError(404, 'Кампания не найдена');
      const days = normalizePeriodDays(url.searchParams.get('days'), DEFAULT_CAMPAIGN_DAYS);
      const period = makePeriod(dayKey, days);
      const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const limitRaw = Number.parseInt(url.searchParams.get('limit') || '20', 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, limitRaw)) : 20;
      const clicks = getCampaignClicks(db, row, { from: period.from, to: period.to, page, limit });
      return sendJson(res, 200, clicks);
    }

    const campaignMatch = /^\/api\/campaigns\/(\d+)$/.exec(pathname);
    if (campaignMatch) {
      requireAuth(req);
      const id = normalizeId(campaignMatch[1]);
      const existing = id ? getCampaignRowById(db, id) : null;
      if (!existing) throw new HttpError(404, 'Кампания не найдена');

      if (method === 'GET') {
        const days = normalizePeriodDays(url.searchParams.get('days'), DEFAULT_CAMPAIGN_DAYS);
        const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const data = getCampaignDetail(db, existing, { dayKey, days, baseUrl, page });
        return sendJson(res, 200, data);
      }

      if (method === 'PUT') {
        assertServiceHeader(req);
        const body = await readJsonBody(req);
        const normalized = normalizeCampaignPayload(body);
        if (!normalized.valid) {
          throw new HttpError(422, normalized.errors[0].message, normalized.errors);
        }
        const row = updateCampaign(db, id, normalized.value);
        if (!row) throw new HttpError(404, 'Кампания не найдена');
        return sendJson(res, 200, { campaign: serializeCampaign(row, baseUrl) });
      }

      if (method === 'DELETE') {
        assertServiceHeader(req);
        const deleted = deleteCampaign(db, id);
        if (!deleted) throw new HttpError(404, 'Кампания не найдена');
        res.writeHead(204, { ...BASE_HEADERS, 'Cache-Control': 'no-store' });
        return res.end();
      }

      throw new HttpError(405, 'Метод не поддерживается');
    }

    throw new HttpError(404, 'Адрес API не найден');
  }

  async function handleRedirect(req, res, url, method) {
    const pathname = url.pathname;
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return sendHtml(res, 405, errorPage('Метод не поддерживается', 'Ссылки кампаний доступны только для GET-запросов.'));
    }

    let publicId = '';
    try {
      publicId = decodeURIComponent(pathname.slice(3)).replace(/\/+$/, '');
    } catch {
      publicId = '';
    }

    if (!/^[A-Za-z0-9_-]{4,32}$/.test(publicId)) {
      return sendHtml(res, 404, errorPage('Кампания не найдена', 'Проверьте ссылку — возможно, в ней опечатка.'));
    }

    const campaignRow = getCampaignRowByPublicId(db, publicId);
    if (!campaignRow) {
      return sendHtml(res, 404, errorPage('Кампания не найдена', 'Проверьте ссылку — возможно, в ней опечатка или кампания была удалена.'));
    }
    if (campaignRow.status !== 'active') {
      return sendHtml(res, 404, errorPage('Кампания недоступна', 'Ссылка неактивна: кампания поставлена на паузу или ещё не запущена.'));
    }

    const campaign = {
      id: Number(campaignRow.id),
      publicId: campaignRow.public_id,
      defaultUrl: campaignRow.default_url,
      status: campaignRow.status,
      rules: parseRules(campaignRow),
    };

    const now = Date.now();
    const ip = getClientIp(req, config.trustProxy) || '';
    let country = null;
    try {
      const lookedUp = geoLookup(ip);
      if (typeof lookedUp === 'string' && /^[A-Z]{2}$/.test(lookedUp)) country = lookedUp.toUpperCase();
    } catch {
      country = null;
    }

    const userAgent = String(req.headers['user-agent'] || '');
    const { device, os, browser } = parseUserAgent(userAgent);
    const language = parseLanguage(req.headers['accept-language']) || null;
    const referrer = sanitizeReferrer(req.headers.referer);

    const params = {};
    for (const [key, value] of url.searchParams) {
      if (!Object.prototype.hasOwnProperty.call(params, key)) params[key] = value;
    }

    const clickId = crypto.randomBytes(8).toString('hex');
    const ctx = {
      clickId,
      campaignId: campaignRow.public_id,
      country,
      device,
      os,
      browser,
      language,
      referrer,
      params,
    };

    const route = resolveRoute(campaign, ctx);
    let finalUrl = '';
    try {
      const parsed = new URL(route.destination);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') finalUrl = parsed.href;
    } catch {
      finalUrl = '';
    }

    if (!finalUrl) {
      console.error('[potok] invalid destination for campaign', campaignRow.public_id);
      return sendHtml(res, 500, errorPage('Не удалось выполнить переход', 'В кампании указан некорректный целевой адрес. Обратитесь к администратору.'));
    }

    if (method === 'GET') {
      const visitorHash = crypto
        .createHmac('sha256', visitorSecret)
        .update(`${ip}|${userAgent}`)
        .digest('hex');
      const ruleId = route.ruleId || 'default';
      const ruleLabel = route.matched ? route.ruleTitle || 'Правило' : DEFAULT_RULE_LABEL;
      try {
        insertClick(db, {
          campaignId: Number(campaignRow.id),
          clickId,
          createdAt: now,
          day: dayKey(now),
          country,
          device,
          os,
          browser,
          language,
          referrer,
          ruleId,
          ruleTitle: ruleLabel,
          destinationUrl: finalUrl,
          visitorHash,
        });
      } catch (error) {
        // Statistics must never break the redirect itself.
        console.error('[potok] failed to record click:', error);
      }
    }

    const safeUrl = escapeHtml(finalUrl);
    const body = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Переход…</title></head><body><p>Перенаправление на <a href="${safeUrl}">${safeUrl}</a>…</p></body></html>`;
    res.writeHead(302, {
      Location: finalUrl,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    if (method === 'HEAD') res.end();
    else res.end(body);
  }

  async function handleStatic(req, res, pathname, method) {
    if (method !== 'GET' && method !== 'HEAD') {
      return sendText(res, 405, 'Метод не поддерживается', { Allow: 'GET, HEAD' });
    }

    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return sendText(res, 400, 'Некорректный путь');
    }
    if (decoded.includes('\0') || decoded.includes('\\')) {
      return sendText(res, 400, 'Некорректный путь');
    }

    const publicDir = path.resolve(config.staticDir);
    let filePath;
    if (decoded === '/' || decoded === '/index.html') {
      filePath = path.join(publicDir, 'index.html');
    } else {
      filePath = path.resolve(publicDir, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);
      if (!filePath.startsWith(publicDir + path.sep)) {
        return sendText(res, 404, 'Не найдено');
      }
    }

    let stat;
    try {
      stat = await fsp.stat(filePath);
      if (!stat.isFile()) throw new Error('not a file');
    } catch {
      return sendText(res, 404, 'Не найдено');
    }

    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      ...BASE_HEADERS,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    };
    if (ext === '.html') headers['Content-Security-Policy'] = CSP;

    res.writeHead(200, headers);
    if (method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    let url;
    try {
      url = new URL(req.url || '/', 'http://potok.local');
    } catch {
      return sendJson(res, 400, { error: 'Некорректный адрес запроса' });
    }
    const pathname = url.pathname;

    // Поддержка размещения в подкаталоге: при BASE_PATH=/tds приложение
    // обслуживает только /tds/... (плюс редирект с / и /tds на /tds/).
    let routePath = pathname;
    if (basePath) {
      if (pathname === '/' || pathname === basePath) {
        if (method !== 'GET' && method !== 'HEAD') {
          return sendText(res, 405, 'Метод не поддерживается', { Allow: 'GET, HEAD' });
        }
        res.writeHead(302, {
          ...BASE_HEADERS,
          Location: `${basePath}/${url.search || ''}`,
          'Cache-Control': 'no-store',
          'Content-Length': 0,
        });
        return res.end();
      }
      if (!pathname.startsWith(`${basePath}/`)) {
        return sendText(res, 404, 'Не найдено');
      }
      routePath = pathname.slice(basePath.length) || '/';
    }
    const routedUrl = basePath ? new URL(`${routePath}${url.search}`, 'http://potok.local') : url;

    try {
      if (routePath === '/health') {
        if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Метод не поддерживается');
        return sendJson(res, 200, { ok: true, timeZone: config.timeZone }, {}, method === 'HEAD');
      }
      if (routePath === '/robots.txt') {
        return sendText(res, 200, `User-agent: *\nDisallow: ${basePath || ''}/\n`, { 'Cache-Control': 'no-store' });
      }
      if (routePath === '/c' || routePath.startsWith('/c/')) {
        return await handleRedirect(req, res, routedUrl, method);
      }
      if (routePath.startsWith('/api/')) {
        return await handleApi(req, res, routedUrl, method);
      }
      return await handleStatic(req, res, routePath, method);
    } catch (error) {
      if (error instanceof HttpError) {
        if (routePath.startsWith('/api/')) {
          return sendJson(res, error.status, {
            error: error.message,
            ...(error.details ? { details: error.details } : {}),
          }, error.headers || {});
        }
        return sendText(res, error.status, error.message, error.headers || {});
      }
      console.error('[potok] unhandled error:', error);
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          // ignore
        }
        return;
      }
      if (routePath.startsWith('/api/')) {
        return sendJson(res, 500, { error: 'Внутренняя ошибка сервера' });
      }
      return sendHtml(res, 500, errorPage('Что-то пошло не так', 'Внутренняя ошибка сервера. Попробуйте обновить страницу позже.'));
    }
  });

  return {
    server,
    db,
    config,
    authInfo,
    close() {
      return new Promise((resolve) => {
        if (!server.listening) {
          closeDatabase(db);
          resolve();
          return;
        }
        server.close(() => {
          closeDatabase(db);
          resolve();
        });
      });
    },
  };
}
