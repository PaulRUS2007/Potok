import crypto from 'node:crypto';
import { getSetting, setSetting } from './db.js';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(parts[4], 'hex');
    const expected = Buffer.from(parts[5], 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N: n,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Creates the admin password hash on first launch. ADMIN_PASSWORD from the
 * environment always wins when it is set; otherwise a random password is
 * generated once and printed by the launcher.
 */
export function bootstrapAuth(db, envPassword) {
  const existingHash = getSetting(db, 'admin_password_hash');
  let generatedPassword = null;

  if (envPassword) {
    if (!existingHash || !verifyPassword(envPassword, existingHash)) {
      setSetting(db, 'admin_password_hash', hashPassword(envPassword));
      db.prepare('DELETE FROM sessions').run();
    }
  } else if (!existingHash) {
    generatedPassword = crypto.randomBytes(12).toString('base64url');
    setSetting(db, 'admin_password_hash', hashPassword(generatedPassword));
  }

  let sessionSecret = getSetting(db, 'session_secret');
  if (!sessionSecret) {
    sessionSecret = crypto.randomBytes(32).toString('hex');
    setSetting(db, 'session_secret', sessionSecret);
  }

  let visitorSecret = getSetting(db, 'visitor_secret');
  if (!visitorSecret) {
    visitorSecret = crypto.randomBytes(32).toString('hex');
    setSetting(db, 'visitor_secret', visitorSecret);
  }

  return { generatedPassword };
}

export function resetAdminPassword(db, password) {
  setSetting(db, 'admin_password_hash', hashPassword(password));
  db.prepare('DELETE FROM sessions').run();
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function createSession(db, ttlMs, now = Date.now()) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256(token);
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    now,
    now + ttlMs,
  );
  return { token, expiresAt: now + ttlMs };
}

export function findSession(db, token, now = Date.now()) {
  if (!token) return null;
  const tokenHash = sha256(token);
  const row = db.prepare('SELECT token_hash, created_at, expires_at FROM sessions WHERE token_hash = ?').get(tokenHash);
  if (!row) return null;
  if (Number(row.expires_at) <= now) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return { createdAt: Number(row.created_at), expiresAt: Number(row.expires_at) };
}

export function deleteSession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    let value = part.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep raw value
    }
    cookies[name] = value;
  }
  return cookies;
}
