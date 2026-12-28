import path from 'node:path';
import { resolveTimeZone } from './time.js';

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function parseNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function normalizeBasePath(value) {
  let raw = String(value == null ? '' : value).trim();
  if (!raw || raw === '/') return { basePath: '', valid: true };
  raw = raw.replace(/\/+$/, '');
  if (!raw.startsWith('/')) raw = `/${raw}`;
  const segments = raw.split('/').slice(1);
  const valid =
    segments.length > 0 &&
    segments.every((segment) => /^[A-Za-z0-9._~-]+$/.test(segment) && segment !== '.' && segment !== '..');
  return { basePath: valid ? raw : '', valid };
}

export function loadConfig(env = process.env, rootDir = process.cwd()) {
  const warnings = [];

  const port = Math.trunc(parseNumber(env.PORT, 3000));
  const host = String(env.HOST || '0.0.0.0').trim() || '0.0.0.0';

  const basePathInput = env.BASE_PATH;
  const normalizedBase = normalizeBasePath(basePathInput);
  const basePath = normalizedBase.basePath;
  if (basePathInput !== undefined && String(basePathInput).trim() !== '' && !normalizedBase.valid) {
    warnings.push(
      `BASE_PATH="${String(basePathInput).trim()}" некорректен (ожидается путь вида /tds) и будет игнорироваться`,
    );
  }

  let dbPath = String(env.DB_PATH || 'data/potok.db').trim();
  if (dbPath !== ':memory:') dbPath = path.resolve(rootDir, dbPath);

  const timeZoneInput = String(env.TIMEZONE || '').trim();
  const timeZone = resolveTimeZone(timeZoneInput);
  if (timeZoneInput && timeZoneInput !== timeZone) {
    warnings.push(`Неизвестный часовой пояс "${timeZoneInput}", используется ${timeZone}`);
  }

  let publicBaseUrl = String(env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (publicBaseUrl) {
    try {
      const parsed = new URL(publicBaseUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol');
    } catch {
      warnings.push(`PUBLIC_BASE_URL="${publicBaseUrl}" некорректен и будет игнорироваться`);
      publicBaseUrl = '';
    }
  }

  const adminPassword = env.ADMIN_PASSWORD ? String(env.ADMIN_PASSWORD) : '';
  if (adminPassword && adminPassword.length < 8) {
    warnings.push('ADMIN_PASSWORD короче 8 символов — рекомендуется более надёжный пароль');
  }

  const sessionTtlHours = Math.max(1, parseNumber(env.SESSION_TTL_HOURS, 24 * 7));
  const cookieSecureEnv = env.COOKIE_SECURE;

  return {
    rootDir,
    port,
    host,
    dbPath,
    basePath,
    adminPassword,
    timeZone,
    trustProxy: parseBool(env.TRUST_PROXY, false),
    publicBaseUrl: publicBaseUrl || null,
    cookieSecure: parseBool(cookieSecureEnv, false),
    cookieSecureForced: cookieSecureEnv !== undefined && cookieSecureEnv !== '',
    sessionTtlMs: Math.round(sessionTtlHours * 60 * 60 * 1000),
    staticDir: path.resolve(rootDir, 'public'),
    maxBodyBytes: 512 * 1024,
    warnings,
  };
}
