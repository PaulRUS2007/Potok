import net from 'node:net';

const BOT_RE = /googlebot|bingbot|yandexbot|yandeximages|mail\.ru_bot|applebot|duckduckbot|baiduspider|yandexbot|yeti\/|sogou|exabot|facebot|ia_archiver|semrushbot|ahrefsbot|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|ccbot|telegrambot|whatsapp|discordbot|slackbot|twitterbot|linkedinbot|pinterestbot|embedly|quora link preview|outbrain|crawler|spider|slurp|bingpreview|facebookexternalhit|headlesschrome|phantomjs|puppeteer|playwright|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|python-requests|python-urllib|aiohttp|httpx|curl\/|wget\/|libwww|go-http-client|okhttp|axios\/|node-fetch|undici|java\/|apache-httpclient|scrapy|postmanruntime|insomnia/i;

export function normalizeIp(raw) {
  let value = String(raw == null ? '' : raw).trim();
  if (!value) return '';

  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end === -1) return '';
    value = value.slice(1, end);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value)) {
    value = value.slice(0, value.lastIndexOf(':'));
  }

  const zoneIndex = value.indexOf('%');
  if (zoneIndex !== -1) value = value.slice(0, zoneIndex);

  if (value.toLowerCase().startsWith('::ffff:') && net.isIP(value.slice(7)) === 4) {
    value = value.slice(7);
  }

  return net.isIP(value) ? value.toLowerCase() : '';
}

/**
 * Extracts the visitor IP. Forwarding headers are trusted only when TRUST_PROXY=true.
 */
export function getClientIp(req, trustProxy = false) {
  if (trustProxy) {
    const headers = req.headers || {};
    const cf = normalizeIp(headers['cf-connecting-ip']);
    if (cf) return cf;

    const forwarded = headers['x-forwarded-for'];
    if (forwarded) {
      for (const part of String(forwarded).split(',')) {
        const ip = normalizeIp(part);
        if (ip) return ip;
      }
    }

    const realIp = normalizeIp(headers['x-real-ip']);
    if (realIp) return realIp;
  }

  return normalizeIp(req.socket && req.socket.remoteAddress);
}

export function parseUserAgent(userAgent) {
  const ua = String(userAgent == null ? '' : userAgent).slice(0, 1024);
  const isBot = !ua || BOT_RE.test(ua);

  let device;
  if (isBot) {
    device = 'bot';
  } else if (/iPad|Tablet|PlayBook|Silk|Kindle|Nexus 7|Nexus 10|SM-T\d|Lenovo TAB/i.test(ua)) {
    device = 'tablet';
  } else if (/Macintosh/i.test(ua) && /Mobile\//i.test(ua)) {
    device = 'tablet';
  } else if (/Mobi|iPhone|iPod|Windows Phone|IEMobile|BlackBerry|BB10|Opera Mini/i.test(ua)) {
    device = 'mobile';
  } else if (/Android/i.test(ua)) {
    device = 'tablet';
  } else {
    device = 'desktop';
  }

  let os = 'Other';
  if (/Windows Phone/i.test(ua)) os = 'Other';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT|Win64|Win32|Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X|Mac_PowerPC/i.test(ua)) os = 'macOS';
  else if (/CrOS/i.test(ua)) os = 'Other';
  else if (/Linux|X11/i.test(ua)) os = 'Linux';

  let browser = 'Other';
  if (/Edg(?:e|A|iOS)?\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera|OPiOS\//i.test(ua)) browser = 'Opera';
  else if (/YaBrowser|YandexBrowser/i.test(ua)) browser = 'Yandex';
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\/|CriOS\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return { device, os, browser, isBot };
}

export function parseLanguage(header) {
  const raw = String(header == null ? '' : header).slice(0, 2000);
  if (!raw.trim()) return '';

  const entries = [];
  let order = 0;
  for (const part of raw.split(',')) {
    const pieces = part.trim().split(';');
    const tag = (pieces[0] || '').trim();
    if (!tag) continue;
    if (tag !== '*' && !/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{1,8})*$/.test(tag)) continue;
    let q = 1;
    for (const piece of pieces.slice(1)) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(piece);
      if (match) {
        const parsed = Number(match[1]);
        if (Number.isFinite(parsed)) q = Math.max(0, Math.min(1, parsed));
      }
    }
    if (q <= 0) continue;
    entries.push({ tag, q, order: order++ });
  }

  entries.sort((a, b) => b.q - a.q || a.order - b.order);
  for (const entry of entries) {
    if (entry.tag === '*') continue;
    const primary = entry.tag.toLowerCase().split(/[-_]/)[0];
    if (/^[a-z]{2,3}$/.test(primary)) return primary;
  }
  return '';
}

export function sanitizeReferrer(header) {
  const raw = String(header == null ? '' : header).trim();
  if (!raw) return null;
  // Strip control characters that are not valid in a stored referrer.
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 1024);
  return clean || null;
}
