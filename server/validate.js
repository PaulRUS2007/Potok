import crypto from 'node:crypto';
import {
  BROWSER_VALUES,
  DEVICE_TYPES,
  OS_VALUES,
  emptyConditions,
  normalizeLanguageTokens,
  validateDestinationUrl,
} from '../public/assets/routing.js';

const MAX_RULES = 50;
const MAX_NAME_LENGTH = 80;
// Имя GET-параметра в условии правила: латиница, цифры, _ . - [ ]
const QUERY_PARAM_NAME_RE = /^[A-Za-z0-9_.\-[\]]{1,64}$/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uniqueValidStrings(raw, allowed, path, addError) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    addError(path, 'Ожидается список значений');
    return [];
  }
  const result = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      addError(path, 'Некорректное значение в списке');
      continue;
    }
    const value = item.trim();
    if (!value) continue;
    if (allowed && !allowed.includes(value)) {
      addError(path, `Недопустимое значение «${value}»`);
      continue;
    }
    if (!result.includes(value)) result.push(value);
  }
  return result;
}

function normalizeConditions(raw, index, addError) {
  const basePath = `rules.${index}.conditions`;
  const result = emptyConditions();
  if (raw === undefined || raw === null) return result;
  if (!isObject(raw)) {
    addError(basePath, 'Некорректные условия правила');
    return result;
  }

  if (raw.countryMode !== undefined && raw.countryMode !== 'include' && raw.countryMode !== 'exclude') {
    addError(`${basePath}.countryMode`, 'Режим страны должен быть include или exclude');
  } else if (raw.countryMode === 'exclude') {
    result.countryMode = 'exclude';
  }

  if (raw.countries !== undefined && raw.countries !== null) {
    if (!Array.isArray(raw.countries)) {
      addError(`${basePath}.countries`, 'Список стран должен быть массивом');
    } else {
      for (const item of raw.countries) {
        if (typeof item !== 'string') {
          addError(`${basePath}.countries`, 'Некорректный код страны');
          continue;
        }
        const code = item.trim().toUpperCase();
        if (!code) continue;
        if (!/^[A-Z]{2}$/.test(code)) {
          addError(`${basePath}.countries`, `Некорректный код страны «${item}»`);
          continue;
        }
        if (!result.countries.includes(code)) result.countries.push(code);
      }
      if (result.countries.length > 260) {
        addError(`${basePath}.countries`, 'Слишком много стран в одном правиле');
        result.countries = result.countries.slice(0, 260);
      }
    }
  }

  result.devices = uniqueValidStrings(raw.devices, DEVICE_TYPES, `${basePath}.devices`, addError);
  result.os = uniqueValidStrings(raw.os, OS_VALUES, `${basePath}.os`, addError);
  result.browsers = uniqueValidStrings(raw.browsers, BROWSER_VALUES, `${basePath}.browsers`, addError);

  if (raw.languages !== undefined && raw.languages !== null) {
    if (!Array.isArray(raw.languages)) {
      addError(`${basePath}.languages`, 'Список языков должен быть массивом');
    } else {
      const languages = [];
      for (const item of raw.languages) {
        if (typeof item !== 'string') {
          addError(`${basePath}.languages`, 'Некорректный код языка');
          continue;
        }
        for (const token of normalizeLanguageTokens(item)) {
          if (!languages.includes(token)) languages.push(token);
        }
      }
      result.languages = languages.slice(0, 20);
    }
  }

  if (raw.referrerContains !== undefined && raw.referrerContains !== null) {
    if (!Array.isArray(raw.referrerContains)) {
      addError(`${basePath}.referrerContains`, 'Список источников должен быть массивом');
    } else {
      const seen = new Set();
      const referrers = [];
      for (const item of raw.referrerContains) {
        if (typeof item !== 'string') {
          addError(`${basePath}.referrerContains`, 'Некорректное значение источника');
          continue;
        }
        const value = item.trim().slice(0, 200);
        if (!value) continue;
        const key = value.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        referrers.push(value);
      }
      result.referrerContains = referrers.slice(0, 20);
    }
  }

  // Условие «Свой параметр»: пары имя=значение из ссылки кампании.
  // Принимаем объекты { name, value } и строки "name=value".
  if (raw.queryParams !== undefined && raw.queryParams !== null) {
    if (!Array.isArray(raw.queryParams)) {
      addError(`${basePath}.queryParams`, 'Список GET-параметров должен быть массивом');
    } else {
      const seen = new Set();
      const items = [];
      for (const item of raw.queryParams) {
        let name = '';
        let value = '';
        if (typeof item === 'string') {
          const eq = item.indexOf('=');
          name = (eq === -1 ? item : item.slice(0, eq)).trim();
          value = eq === -1 ? '' : item.slice(eq + 1).trim();
        } else if (isObject(item)) {
          name = typeof item.name === 'string' ? item.name.trim() : '';
          const rawValue = item.value;
          if (rawValue === undefined || rawValue === null) value = '';
          else if (typeof rawValue === 'string') value = rawValue.trim();
          else if (typeof rawValue === 'number' || typeof rawValue === 'boolean') value = String(rawValue);
          else value = '';
        } else {
          addError(`${basePath}.queryParams`, 'Некорректный GET-параметр в условии');
          continue;
        }
        if (!QUERY_PARAM_NAME_RE.test(name)) {
          addError(
            `${basePath}.queryParams`,
            name ? `Некорректное имя GET-параметра «${name}»` : 'Укажите имя GET-параметра',
          );
          continue;
        }
        if (value.length > 300) value = value.slice(0, 300);
        if (/[\u0000-\u001f\u007f]/.test(value)) {
          addError(`${basePath}.queryParams`, `Некорректное значение GET-параметра «${name}»`);
          continue;
        }
        const key = `${name}\u0000${value}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (items.length < 20) items.push({ name, value });
      }
      result.queryParams = items;
    }
  }

  if (result.countries.length === 0) result.countryMode = 'include';
  return result;
}

function newRuleId() {
  return `r_${crypto.randomBytes(5).toString('hex')}`;
}

/**
 * Validates and normalizes a campaign payload. Returns { valid, errors, value }.
 * Errors are objects: { path, message }.
 */
export function normalizeCampaignPayload(input) {
  const errors = [];
  const addError = (path, message) => errors.push({ path, message });

  if (!isObject(input)) {
    return { valid: false, errors: [{ path: '', message: 'Ожидается JSON-объект кампании' }], value: null };
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    addError('name', 'Укажите название кампании');
  } else if (name.length > MAX_NAME_LENGTH) {
    addError('name', `Название кампании не должно превышать ${MAX_NAME_LENGTH} символов`);
  }

  let status = 'active';
  if (input.status !== undefined) {
    if (input.status !== 'active' && input.status !== 'paused') {
      addError('status', 'Статус должен быть active или paused');
    } else {
      status = input.status;
    }
  }

  const defaultUrl = typeof input.defaultUrl === 'string' ? input.defaultUrl.trim() : '';
  if (!validateDestinationUrl(defaultUrl)) {
    addError('defaultUrl', 'Укажите корректный URL по умолчанию, начинающийся с http:// или https://');
  }

  const rules = [];
  const usedIds = new Set();
  if (input.rules !== undefined && input.rules !== null) {
    if (!Array.isArray(input.rules)) {
      addError('rules', 'Правила должны быть массивом');
    } else {
      if (input.rules.length > MAX_RULES) {
        addError('rules', `Слишком много правил: максимум ${MAX_RULES}`);
      }
      const limit = Math.min(input.rules.length, MAX_RULES);
      for (let i = 0; i < limit; i += 1) {
        const raw = input.rules[i];
        if (!isObject(raw)) {
          addError(`rules.${i}`, `Правило ${i + 1}: некорректный формат`);
          continue;
        }

        let id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(raw.id) ? raw.id : newRuleId();
        if (usedIds.has(id)) id = newRuleId();
        usedIds.add(id);

        const title = typeof raw.title === 'string' ? raw.title.trim() : '';
        if (title.length > MAX_NAME_LENGTH) {
          addError(`rules.${i}.title`, `Правило ${i + 1}: название не должно превышать ${MAX_NAME_LENGTH} символов`);
        }

        const url = typeof raw.url === 'string' ? raw.url.trim() : '';
        if (!validateDestinationUrl(url)) {
          addError(`rules.${i}.url`, `Правило ${i + 1}: укажите корректный целевой URL, начинающийся с http:// или https://`);
        }

        rules.push({
          id,
          title: title.slice(0, MAX_NAME_LENGTH),
          url,
          conditions: normalizeConditions(raw.conditions, i, addError),
        });
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, value: null };
  }

  return {
    valid: true,
    errors: [],
    value: { name, status, defaultUrl, rules },
  };
}
