// Shared routing logic. Used by the Node.js backend and by the browser
// (rule tester), so the preview always matches real redirects.

export const DEVICE_TYPES = ['mobile', 'desktop', 'tablet', 'bot'];
export const OS_VALUES = ['Android', 'iOS', 'Windows', 'macOS', 'Linux', 'Other'];
export const BROWSER_VALUES = ['Chrome', 'Safari', 'Edge', 'Firefox', 'Yandex', 'Opera', 'Other'];

export const DEFAULT_RULE_LABEL = 'По умолчанию';

export function emptyConditions() {
  return {
    countryMode: 'include',
    countries: [],
    devices: [],
    os: [],
    browsers: [],
    languages: [],
    referrerContains: [],
    queryParams: [],
  };
}

export function ruleTitle(rule, index = 0) {
  const title = String(rule && rule.title != null ? rule.title : '').trim();
  return title || `Правило ${index + 1}`;
}

/**
 * Checks whether the visitor context matches every selected condition of a rule.
 * Empty condition arrays mean "any value".
 */
export function ruleMatches(conditions, ctx = {}) {
  const c = conditions || {};

  const countries = Array.isArray(c.countries) ? c.countries : [];
  if (countries.length) {
    const listed = Boolean(ctx.country) && countries.includes(ctx.country);
    if (c.countryMode === 'exclude') {
      if (listed) return false;
    } else if (!listed) {
      return false;
    }
  }

  const devices = Array.isArray(c.devices) ? c.devices : [];
  if (devices.length && !devices.includes(ctx.device)) return false;

  const osList = Array.isArray(c.os) ? c.os : [];
  if (osList.length && !osList.includes(ctx.os)) return false;

  const browsers = Array.isArray(c.browsers) ? c.browsers : [];
  if (browsers.length && !browsers.includes(ctx.browser)) return false;

  const languages = Array.isArray(c.languages) ? c.languages : [];
  if (languages.length) {
    const lang = String(ctx.language || '').toLowerCase();
    if (!languages.some((item) => String(item).toLowerCase() === lang)) return false;
  }

  const referrers = Array.isArray(c.referrerContains) ? c.referrerContains : [];
  if (referrers.length) {
    const ref = String(ctx.referrer || '').toLowerCase();
    if (!ref) return false;
    if (!referrers.some((part) => part && ref.includes(String(part).toLowerCase()))) return false;
  }

  // Условия по GET-параметрам ссылки кампании. Имя параметра должно присутствовать
  // в ссылке; пустое ожидаемое значение означает «достаточно наличия параметра».
  // Несколько значений одного имени объединяются по ИЛИ, разные имена — по И.
  const queryParams = Array.isArray(c.queryParams) ? c.queryParams : [];
  if (queryParams.length) {
    const actual = ctx.params && typeof ctx.params === 'object' ? ctx.params : {};
    const groups = new Map();
    for (const item of queryParams) {
      const name = item && item.name != null ? String(item.name) : '';
      if (!name) continue;
      const value = item.value != null ? String(item.value) : '';
      if (!groups.has(name)) groups.set(name, []);
      if (!groups.get(name).includes(value)) groups.get(name).push(value);
    }
    for (const [name, values] of groups) {
      if (!Object.prototype.hasOwnProperty.call(actual, name)) return false;
      const actualValue = actual[name] != null ? String(actual[name]) : '';
      if (!values.some((value) => value === '' || value === actualValue)) return false;
    }
  }

  return true;
}

/**
 * Replaces known macros in a destination URL template.
 * Values are URL-encoded; missing query parameters become an empty string.
 */
export function applyMacros(template, ctx = {}) {
  const params = ctx.params || {};
  const values = {
    click_id: ctx.clickId != null ? ctx.clickId : '',
    campaign_id: ctx.campaignId != null ? ctx.campaignId : '',
    country: ctx.country != null ? ctx.country : '',
    device: ctx.device != null ? ctx.device : '',
    os: ctx.os != null ? ctx.os : '',
    browser: ctx.browser != null ? ctx.browser : '',
    lang: ctx.language != null ? ctx.language : '',
    language: ctx.language != null ? ctx.language : '',
    referrer: ctx.referrer != null ? ctx.referrer : '',
  };

  return String(template == null ? '' : template).replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, token) => {
    if (token.startsWith('param.')) {
      const key = token.slice(6);
      if (!key) return match;
      const raw = params[key];
      if (raw === undefined || raw === null) return '';
      return encodeURIComponent(String(raw).slice(0, 512));
    }
    if (Object.prototype.hasOwnProperty.call(values, token)) {
      return encodeURIComponent(String(values[token]).slice(0, 1024));
    }
    return match;
  });
}

/**
 * Evaluates rules top to bottom. Returns the first matching rule or the fallback URL.
 */
export function resolveRoute(campaign, ctx = {}) {
  const rules = campaign && Array.isArray(campaign.rules) ? campaign.rules : [];
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i];
    if (rule && ruleMatches(rule.conditions, ctx)) {
      const template = rule.url || '';
      return {
        matched: true,
        ruleId: rule.id,
        ruleIndex: i,
        ruleTitle: ruleTitle(rule, i),
        template,
        destination: applyMacros(template, ctx),
      };
    }
  }
  const template = campaign && campaign.defaultUrl ? campaign.defaultUrl : '';
  return {
    matched: false,
    ruleId: 'default',
    ruleIndex: -1,
    ruleTitle: DEFAULT_RULE_LABEL,
    template,
    destination: applyMacros(template, ctx),
  };
}

/**
 * Validates an http(s) destination URL. Macros like {click_id} or {param.sub1}
 * are allowed in the path, query and hash, but not in the hostname.
 */
export function validateDestinationUrl(raw) {
  if (typeof raw !== 'string') return false;
  const value = raw.trim();
  if (!value || value.length > 2048) return false;
  if (/[\u0000-\u001f\u007f\s]/.test(value)) return false;
  if (!/^https?:\/\//i.test(value)) return false;

  const schemeEnd = value.indexOf('://') + 3;
  const authority = value.slice(schemeEnd).split(/[/?#]/, 1)[0];
  if (!authority || /[{}]/.test(authority)) return false;

  const candidate = value.replace(/\{[a-zA-Z0-9_.-]+\}/g, 'x');
  try {
    const url = new URL(candidate);
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}

export function splitCsv(value) {
  return String(value == null ? '' : value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function normalizeLanguageTokens(value) {
  const result = [];
  for (const part of splitCsv(value)) {
    const token = part.toLowerCase().split(/[-_]/)[0];
    if (/^[a-z]{2,3}$/.test(token) && !result.includes(token)) result.push(token);
  }
  return result;
}
