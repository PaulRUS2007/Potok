import {
  BROWSER_VALUES,
  DEVICE_TYPES,
  OS_VALUES,
  emptyConditions,
  normalizeLanguageTokens,
  resolveRoute,
  splitCsv,
  validateDestinationUrl,
} from './routing.js';
import { icon, brandMark } from './icons.js';

const root = document.getElementById('app');
const PERIODS = [7, 14, 30, 90];
const DETAIL_PAGE_SIZE = 20;

const DEVICE_META = {
  mobile: { singular: 'Смартфон', plural: 'Смартфоны', icon: 'smartphone', tone: 'indigo' },
  desktop: { singular: 'Компьютер', plural: 'Компьютеры', icon: 'monitor', tone: 'teal' },
  tablet: { singular: 'Планшет', plural: 'Планшеты', icon: 'tablet', tone: 'amber' },
  bot: { singular: 'Бот / скрипт', plural: 'Боты и скрипты', icon: 'bot', tone: 'slate' },
};

const state = {
  user: null,
  meta: null,
  countryMap: new Map(),
  authView: 'checking',
  loginNotice: '',
  route: { name: 'overview' },
  viewError: null,
  overviewDays: 14,
  overview: null,
  campaigns: [],
  campaignFilter: 'all',
  campaignSearch: '',
  detailDays: 30,
  detail: null,
  detailCampaignId: null,
  editor: null,
  editorErrors: {},
  testerDefaults: {
    country: 'RU',
    device: 'mobile',
    os: 'Android',
    browser: 'Chrome',
    language: 'ru',
    referrer: '',
    query: 'sub1=test&utm_source=google',
  },
};

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                 */
/* ------------------------------------------------------------------ */

function esc(value) {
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

const numberFormatter = new Intl.NumberFormat('ru-RU');

function fmtNum(value) {
  return numberFormatter.format(Number(value) || 0);
}

function plural(count, one, few, many) {
  const n = Math.abs(Number(count) || 0);
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

function clicksWord(count) {
  return plural(count, 'переход', 'перехода', 'переходов');
}

function rulesWord(count) {
  return plural(count, 'правило', 'правила', 'правил');
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatFullDateTime(ms) {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatDateTime(ms) {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (startOfDay === startOfToday) return `сегодня, ${time}`;
  if (startOfDay === startOfToday - 86400000) return `вчера, ${time}`;
  if (d.getFullYear() === now.getFullYear()) return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}, ${time}`;
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}, ${time}`;
}

function dayToDate(day) {
  return new Date(`${day}T12:00:00Z`);
}

function formatDayShort(day) {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}`;
}

let dayLongFormatter = null;

function formatDayLong(day) {
  if (!dayLongFormatter) {
    dayLongFormatter = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  }
  return dayLongFormatter.format(dayToDate(day));
}

function formatDayRange(from, to) {
  return `${formatDayShort(from)} — ${formatDayShort(to)}`;
}

function shortUrl(url) {
  return String(url || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

function prettyBrowser(value) {
  return value === 'Other' ? 'Другой' : value;
}

function prettyOs(value) {
  return value === 'Other' ? 'Другая' : value;
}

function barPct(value, max) {
  if (!max || !value) return 0;
  return Math.max(4, Math.min(100, Math.round((value / max) * 100)));
}

function sharePct(value, total) {
  if (!total) return 0;
  return Math.round((value / total) * 100);
}

function countryInfo(code) {
  if (!code || code === '??') return { code: '??', name: 'Не определено' };
  return { code, name: state.countryMap.get(code) || code };
}

function geoBadge(code) {
  const info = countryInfo(code);
  return `<span class="geo-badge${info.code === '??' ? ' unknown' : ''}">${info.code === '??' ? '??' : esc(info.code)}</span>`;
}

function dedupeStrings(values) {
  const seen = new Set();
  const result = [];
  for (const raw of values) {
    const value = String(raw).trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

function makeRuleId() {
  const bytes = new Uint8Array(5);
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `r_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function parseRoute() {
  const raw = String(location.hash || '').replace(/^#/, '');
  if (!raw || raw === '/' || raw === '/overview') return { name: 'overview' };
  const [pathPart] = raw.split('?');
  const parts = pathPart
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  if (parts[0] !== 'campaigns') return { name: 'not-found' };
  if (parts.length === 1) return { name: 'campaigns' };
  if (parts.length === 2 && parts[1] === 'new') return { name: 'campaign-new' };
  if (parts.length === 2 && /^\d+$/.test(parts[1])) return { name: 'campaign-detail', id: Number(parts[1]) };
  if (parts.length === 3 && parts[2] === 'edit' && /^\d+$/.test(parts[1])) {
    return { name: 'campaign-edit', id: Number(parts[1]) };
  }
  return { name: 'not-found' };
}

/* ------------------------------------------------------------------ */
/* API, toasts, clipboard                                             */
/* ------------------------------------------------------------------ */

// Приложение может работать в подкаталоге (например, https://site/tds/):
// адрес API вычисляется относительно адреса страницы, а не от корня домена.
const API_BASE = new URL('api', document.baseURI).pathname.replace(/\/+$/, '');

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'X-Requested-With': 'potok' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    const error = new Error('Нет соединения с сервером. Проверьте, что Potok запущен.');
    error.status = 0;
    throw error;
  }

  let data = null;
  const type = response.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    data = await response.json().catch(() => null);
  }

  if (!response.ok) {
    const error = new Error((data && data.error) || `Ошибка запроса (${response.status})`);
    error.status = response.status;
    error.details = data && data.details ? data.details : null;
    if (response.status === 401 && path !== '/login' && path !== '/me') {
      error.silent = true;
      onSessionExpired();
    }
    throw error;
  }
  return data;
}

function closeAllDialogs() {
  document.querySelectorAll('dialog.modal').forEach((dialog) => {
    try {
      dialog.close();
      dialog.remove();
    } catch {
      // ignore
    }
  });
}

function onSessionExpired() {
  state.user = null;
  state.overview = null;
  state.campaigns = [];
  state.detail = null;
  state.editor = null;
  state.loginNotice = 'Сессия истекла. Войдите снова, чтобы продолжить работу.';
  closeAllDialogs();
  renderLogin();
}

function toast(message, type = 'success') {
  let host = document.getElementById('toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toast-host';
    host.className = 'toast-host';
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const iconName = type === 'success' ? 'check-circle' : type === 'error' ? 'alert-circle' : 'info';
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `${icon(iconName, 18)}<span>${esc(message)}</span>`;
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 260);
  }, type === 'error' ? 5000 : 3200);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy approach
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Login screen                                                       */
/* ------------------------------------------------------------------ */

function renderLogin() {
  state.authView = 'login';
  document.title = 'Вход — Potok';
  const notice = state.loginNotice
    ? `<div class="login-notice">${icon('info', 17)}<span>${esc(state.loginNotice)}</span></div>`
    : '';
  root.innerHTML = `
  <div class="login-page">
    <section class="login-hero">
      <div class="hero-orb orb-one"></div>
      <div class="hero-orb orb-two"></div>
      <div class="hero-grid-bg"></div>
      <div class="login-brand">${brandMark(38)}<span>Potok</span></div>
      <div class="hero-content">
        <span class="hero-kicker"><i></i> Traffic management system</span>
        <h1>Весь ваш трафик —<br><span>под контролем.</span></h1>
        <p class="hero-lead">Создавайте кампании, распределяйте посетителей по гео и устройству и следите за каждым переходом в реальном времени.</p>
        <div class="hero-flow">
          <div class="flow-node">
            <span class="flow-ico">${icon('link', 18)}</span>
            <div><b>Кампания</b><small>/c/ab12Cd34</small></div>
          </div>
          <span class="flow-arrow">${icon('arrow-right', 16)}</span>
          <div class="flow-node">
            <span class="flow-ico">${icon('route', 18)}</span>
            <div><b>Правила</b><small>гео · устройство · источник</small></div>
          </div>
          <span class="flow-arrow">${icon('arrow-right', 16)}</span>
          <div class="flow-node">
            <span class="flow-ico">${icon('target', 18)}</span>
            <div><b>Оффер</b><small>нужный URL</small></div>
          </div>
        </div>
      </div>
      <div class="hero-footer">
        <span>${icon('shield', 15)} Self-hosted · ваши данные у вас</span>
        <span>v1.0</span>
      </div>
    </section>
    <section class="login-panel">
      <form class="login-card" id="login-form" novalidate>
        <div class="login-mobile-brand">${brandMark(34)}<span>Potok</span></div>
        <span class="login-kicker">Панель управления</span>
        <h2>Вход в систему</h2>
        <p class="login-sub">Введите пароль администратора, чтобы продолжить работу</p>
        ${notice}
        <div class="field">
          <label for="login-password">Пароль</label>
          <div class="password-wrap">
            <span class="password-ico">${icon('lock', 18)}</span>
            <input id="login-password" class="input input-with-icons" type="password" name="password" placeholder="••••••••••••" autocomplete="current-password" required>
            <button type="button" class="input-tail" data-action="toggle-password" aria-label="Показать пароль">${icon('eye', 18)}</button>
          </div>
        </div>
        <div class="login-error" id="login-error" role="alert" hidden></div>
        <button type="submit" class="btn btn-primary btn-lg btn-block" id="login-submit">Войти в панель ${icon('arrow-right', 18)}</button>
        <p class="login-footnote">${icon('shield', 14)} Пароль хранится в виде хеша и не передаётся третьим лицам</p>
      </form>
    </section>
  </div>`;
  bindLoginForm();
  const input = document.getElementById('login-password');
  if (input) input.focus();
}

function showLoginError(message) {
  const box = document.getElementById('login-error');
  if (!box) return;
  box.hidden = !message;
  box.innerHTML = message ? `${icon('alert-circle', 17)}<span>${esc(message)}</span>` : '';
  if (message) {
    const card = root.querySelector('.login-card');
    if (card) {
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
    }
  }
}

function bindLoginForm() {
  const form = document.getElementById('login-form');
  if (!form) return;
  const input = document.getElementById('login-password');
  const submit = document.getElementById('login-submit');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = input ? input.value : '';
    if (!password) {
      showLoginError('Введите пароль администратора');
      if (input) input.focus();
      return;
    }
    showLoginError('');
    const original = submit.innerHTML;
    submit.disabled = true;
    submit.innerHTML = '<span class="spinner spinner-light spinner-sm"></span> Проверяем пароль…';
    try {
      const data = await api('/login', { method: 'POST', body: { password } });
      state.user = data.user;
      state.loginNotice = '';
      state.overview = null;
      state.campaigns = [];
      state.detail = null;
      state.detailCampaignId = null;
      state.editor = null;
      state.editorErrors = {};
      state.overviewDays = 14;
      state.detailDays = 30;
      state.campaignFilter = 'all';
      state.campaignSearch = '';
      await loadMeta();
      if (!location.hash) history.replaceState(null, '', '#/overview');
      await handleRoute();
    } catch (error) {
      if (error.status === 401) showLoginError('Неверный пароль. Проверьте раскладку и попробуйте снова.');
      else if (error.status === 429) showLoginError(error.message);
      else showLoginError(error.message || 'Не удалось войти');
      submit.disabled = false;
      submit.innerHTML = original;
      if (input) {
        input.focus();
        input.select();
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/* Shell & common UI pieces                                           */
/* ------------------------------------------------------------------ */

function sidebarHtml(active) {
  return `
  <aside class="sidebar" id="sidebar">
    <div class="sidebar-top">
      <a class="brand" href="#/overview" aria-label="Potok — на главную">${brandMark(38)}<span class="brand-text"><b>Potok</b><small>traffic manager</small></span></a>
      <button type="button" class="icon-btn sidebar-close" data-action="close-sidebar" aria-label="Закрыть меню">${icon('x', 20)}</button>
    </div>
    <nav class="side-nav" aria-label="Основная навигация">
      <div class="nav-caption">Панель управления</div>
      <a class="nav-item${active === 'overview' ? ' active' : ''}" href="#/overview">${icon('overview', 19)}<span>Обзор</span></a>
      <a class="nav-item${active === 'campaigns' ? ' active' : ''}" href="#/campaigns">${icon('send', 19)}<span>Кампании</span></a>
    </nav>
    <div class="side-spacer"></div>
    <div class="side-tip">
      <div class="side-tip-icon">${icon('zap', 16)}</div>
      <b>Поток под контролем</b>
      <p>Одна ссылка кампании — и каждый посетитель попадает на подходящий URL по гео и устройству.</p>
    </div>
    <div class="side-user">
      <div class="avatar">A</div>
      <div class="user-meta"><b>Администратор</b><span>полный доступ</span></div>
      <button type="button" class="icon-btn side-logout" data-action="logout" title="Выйти" aria-label="Выйти">${icon('logout', 18)}</button>
    </div>
  </aside>`;
}

function shellHtml(content, active) {
  return `
  <div class="shell">
    ${sidebarHtml(active)}
    <div class="sidebar-scrim" data-action="close-sidebar"></div>
    <div class="main">
      <header class="mobile-bar">
        <button type="button" class="icon-btn" data-action="toggle-sidebar" aria-label="Открыть меню">${icon('menu', 22)}</button>
        <a class="mobile-brand" href="#/overview">${brandMark(28)}<span>Potok</span></a>
        <span class="mobile-bar-spacer"></span>
      </header>
      <main class="content">${content}</main>
    </div>
  </div>`;
}

function showLoadingShell(active, text) {
  document.title = 'Загрузка… — Potok';
  root.innerHTML = shellHtml(
    `<div class="view-loading"><span class="spinner spinner-lg"></span><p>${esc(text || 'Загружаем данные…')}</p></div>`,
    active,
  );
  window.scrollTo(0, 0);
}

function pageHead(title, subtitle, actions = '') {
  return `
  <div class="page-head">
    <div class="page-head-text">
      <h1>${title}</h1>
      ${subtitle ? `<p>${subtitle}</p>` : ''}
    </div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}
  </div>`;
}

function periodControl(days, scope) {
  return `<div class="segmented" role="group" aria-label="Период">
    ${PERIODS.map(
      (value) =>
        `<button type="button" class="seg-btn${days === value ? ' active' : ''}" data-action="period-${scope}" data-days="${value}" aria-pressed="${days === value}">${value} дн.</button>`,
    ).join('')}
  </div>`;
}

function deltaBadge(current, previous) {
  if (!previous) {
    if (!current) {
      return '<span class="delta neutral">0%</span><span class="stat-foot">к прошлому периоду</span>';
    }
    return `<span class="delta neutral">${icon('sparkles', 13)} новый трафик</span><span class="stat-foot">в прошлом периоде — 0</span>`;
  }
  const diff = Math.round(((current - previous) / previous) * 100);
  if (diff === 0) return '<span class="delta neutral">0%</span><span class="stat-foot">к прошлому периоду</span>';
  const up = diff > 0;
  return `<span class="delta ${up ? 'up' : 'down'}">${icon(up ? 'trend-up' : 'trend-down', 13)} ${Math.abs(diff)}%</span><span class="stat-foot">к прошлому периоду</span>`;
}

function statCard({ label, value, iconName, tone, foot }) {
  return `
  <div class="stat-card">
    <div class="stat-top">
      <span class="stat-label">${esc(label)}</span>
      <span class="stat-ico tone-${tone}">${icon(iconName, 19)}</span>
    </div>
    <div class="stat-value">${fmtNum(value)}</div>
    <div class="stat-bottom">${foot || ''}</div>
  </div>`;
}

function statusBadge(status) {
  const active = status === 'active';
  return `<span class="status-badge ${active ? 'is-active' : 'is-paused'}"><i></i>${active ? 'Активна' : 'На паузе'}</span>`;
}

function emptyMini(text, large = false) {
  return `<div class="empty-mini${large ? ' empty-mini-lg' : ''}">${icon('chart', large ? 24 : 18)}<span>${esc(text)}</span></div>`;
}

/* ------------------------------------------------------------------ */
/* Traffic chart (inline SVG, no chart library)                       */
/* ------------------------------------------------------------------ */

let lastChartSeries = [];

function renderChart(series, emptyText = 'Переходов за этот период пока нет') {
  const list = Array.isArray(series) ? series : [];
  lastChartSeries = list;
  const n = list.length;
  const maxValue = list.reduce((max, item) => Math.max(max, item.clicks, item.unique), 0);

  if (!n || maxValue === 0) {
    return `
    <div class="chart-wrap chart-empty-wrap">
      <div class="chart-empty">
        <div class="chart-empty-ico">${icon('chart', 24)}</div>
        <b>${esc(emptyText)}</b>
        <span>Появится здесь сразу после первых переходов по ссылке кампании</span>
      </div>
    </div>`;
  }

  const W = 760;
  const H = 256;
  const padL = 42;
  const padR = 18;
  const padT = 18;
  const padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const niceMax = Math.max(4, Math.ceil(maxValue / 4) * 4);
  const xFor = (i) => padL + (n <= 1 ? innerW / 2 : (i * innerW) / (n - 1));
  const yFor = (value) => padT + innerH - (value / niceMax) * innerH;

  let grid = '';
  let yLabels = '';
  for (let k = 0; k <= 4; k += 1) {
    const tick = (niceMax / 4) * k;
    const y = yFor(tick).toFixed(1);
    grid += `<line x1="${padL}" x2="${W - padR}" y1="${y}" y2="${y}" class="chart-grid"/>`;
    yLabels += `<text x="${padL - 10}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" class="chart-axis">${tick}</text>`;
  }

  const clicksPoints = list.map((item, i) => [xFor(i), yFor(item.clicks)]);
  const uniquePoints = list.map((item, i) => [xFor(i), yFor(item.unique)]);
  const toLine = (points) =>
    points.map((point, i) => `${i === 0 ? 'M' : 'L'}${point[0].toFixed(1)} ${point[1].toFixed(1)}`).join(' ');
  const baseline = (padT + innerH).toFixed(1);
  const areaPath = `${toLine(clicksPoints)} L ${xFor(n - 1).toFixed(1)} ${baseline} L ${xFor(0).toFixed(1)} ${baseline} Z`;

  let dots = '';
  if (n <= 14) {
    dots += clicksPoints
      .map((point) => `<circle cx="${point[0].toFixed(1)}" cy="${point[1].toFixed(1)}" r="3" class="chart-dot chart-dot-click"/>`)
      .join('');
    dots += uniquePoints
      .map((point) => `<circle cx="${point[0].toFixed(1)}" cy="${point[1].toFixed(1)}" r="2.6" class="chart-dot chart-dot-unique"/>`)
      .join('');
  }

  let tickIndices;
  if (n <= 8) tickIndices = list.map((_, i) => i);
  else tickIndices = Array.from({ length: 7 }, (_, k) => Math.round((k * (n - 1)) / 6));
  tickIndices = [...new Set(tickIndices)];
  const xLabels = tickIndices
    .map((i) => `<text x="${xFor(i).toFixed(1)}" y="${H - 9}" text-anchor="middle" class="chart-axis">${formatDayShort(list[i].day)}</text>`)
    .join('');

  let bands = '';
  list.forEach((item, i) => {
    const left = i === 0 ? padL : (xFor(i - 1) + xFor(i)) / 2;
    const right = i === n - 1 ? W - padR : (xFor(i) + xFor(i + 1)) / 2;
    bands += `<rect class="chart-band" data-index="${i}" data-x="${xFor(i).toFixed(1)}" data-yc="${yFor(item.clicks).toFixed(1)}" data-yu="${yFor(item.unique).toFixed(1)}" x="${left.toFixed(1)}" y="${padT}" width="${Math.max(1, right - left).toFixed(1)}" height="${innerH}"/>`;
  });

  return `
  <div class="chart-wrap" data-chart>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="График переходов и уникальных посетителей">
      <defs>
        <linearGradient id="chartFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#5b55e6" stop-opacity="0.24"/>
          <stop offset="100%" stop-color="#5b55e6" stop-opacity="0"/>
        </linearGradient>
      </defs>
      ${grid}
      ${yLabels}
      ${xLabels}
      <path d="${areaPath}" fill="url(#chartFill)"/>
      <path d="${toLine(uniquePoints)}" class="chart-line chart-line-unique"/>
      <path d="${toLine(clicksPoints)}" class="chart-line chart-line-clicks"/>
      ${dots}
      <line class="chart-guide" x1="0" x2="0" y1="${padT}" y2="${padT + innerH}"/>
      <circle class="chart-focus chart-focus-unique" r="4.5" cx="0" cy="0"/>
      <circle class="chart-focus chart-focus-click" r="5" cx="0" cy="0"/>
      ${bands}
    </svg>
    <div class="chart-tip" hidden></div>
  </div>`;
}

function bindChart() {
  const wrap = root.querySelector('[data-chart]');
  if (!wrap) return;
  const tip = wrap.querySelector('.chart-tip');
  const guide = wrap.querySelector('.chart-guide');
  const focusClick = wrap.querySelector('.chart-focus-click');
  const focusUnique = wrap.querySelector('.chart-focus-unique');
  const bands = wrap.querySelectorAll('.chart-band');
  if (!tip || !bands.length) return;

  const hide = () => {
    tip.hidden = true;
    if (guide) guide.style.visibility = 'hidden';
    if (focusClick) focusClick.style.visibility = 'hidden';
    if (focusUnique) focusUnique.style.visibility = 'hidden';
  };

  const show = (band) => {
    const index = Number(band.dataset.index);
    const item = lastChartSeries[index];
    if (!item) return;
    const x = band.dataset.x;
    if (guide) {
      guide.setAttribute('x1', x);
      guide.setAttribute('x2', x);
      guide.style.visibility = 'visible';
    }
    if (focusClick) {
      focusClick.setAttribute('cx', x);
      focusClick.setAttribute('cy', band.dataset.yc);
      focusClick.style.visibility = 'visible';
    }
    if (focusUnique) {
      focusUnique.setAttribute('cx', x);
      focusUnique.setAttribute('cy', band.dataset.yu);
      focusUnique.style.visibility = 'visible';
    }
    tip.innerHTML = `<span class="chart-tip-day">${formatDayLong(item.day)}</span>
      <span class="chart-tip-row"><i class="legend-dot primary"></i>Переходы<b>${fmtNum(item.clicks)}</b></span>
      <span class="chart-tip-row"><i class="legend-dot teal"></i>Уникальные<b>${fmtNum(item.unique)}</b></span>`;
    tip.hidden = false;
    const wrapRect = wrap.getBoundingClientRect();
    const bandRect = band.getBoundingClientRect();
    const centre = bandRect.left - wrapRect.left + bandRect.width / 2;
    const left = Math.max(8, Math.min(wrapRect.width - tip.offsetWidth - 8, centre - tip.offsetWidth / 2));
    tip.style.left = `${left}px`;
  };

  bands.forEach((band) => {
    const handler = () => show(band);
    band.addEventListener('pointerenter', handler);
    band.addEventListener('pointermove', handler);
    band.addEventListener('pointerleave', hide);
  });
  wrap.addEventListener('pointerleave', hide);
}

/* ------------------------------------------------------------------ */
/* Breakdown components                                               */
/* ------------------------------------------------------------------ */

function renderGeoList(items, emptyText = 'Переходов пока нет') {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return emptyMini(emptyText);
  const max = Math.max(...list.map((item) => item.clicks), 1);
  return `<div class="rank-list">${list
    .map((item) => {
      const info = countryInfo(item.country);
      return `<div class="rank-row">
        <div class="rank-head">${geoBadge(item.country)}<span class="rank-name">${esc(info.name)}</span><span class="rank-val">${fmtNum(item.clicks)}</span></div>
        <div class="progress"><span style="width:${barPct(item.clicks, max)}%"></span></div>
      </div>`;
    })
    .join('')}</div>`;
}

function renderDeviceList(items, total, emptyText = 'Переходов пока нет') {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return emptyMini(emptyText);
  return `<div class="device-list">${list
    .map((item) => {
      const meta = DEVICE_META[item.device] || { plural: item.device, icon: 'monitor', tone: 'slate' };
      const share = sharePct(item.clicks, total);
      return `<div class="device-row">
        <span class="device-ico tone-${meta.tone}">${icon(meta.icon, 18)}</span>
        <div class="device-body">
          <div class="device-head"><span class="device-name">${esc(meta.plural)}</span><span class="device-count">${fmtNum(item.clicks)} <small>${share}%</small></span></div>
          <div class="progress"><span style="width:${barPct(item.clicks, total)}%"></span></div>
        </div>
      </div>`;
    })
    .join('')}</div>`;
}

function renderBarList(items, getNameFn, emptyText = 'Нет данных') {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return emptyMini(emptyText);
  const max = Math.max(...list.map((item) => item.clicks), 1);
  return `<div class="bar-list">${list
    .map(
      (item) => `<div class="bar-row">
        <div class="bar-head"><span class="bar-name">${esc(getNameFn(item))}</span><span class="bar-val">${fmtNum(item.clicks)}</span></div>
        <div class="progress progress-sm"><span style="width:${barPct(item.clicks, max)}%"></span></div>
      </div>`,
    )
    .join('')}</div>`;
}

function renderRuleList(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return emptyMini('Переходов пока нет');
  const max = Math.max(...list.map((item) => item.clicks), 1);
  return `<div class="rank-list">${list
    .map(
      (item) => `<div class="rank-row">
        <div class="rank-head"><span class="rule-dot${item.ruleId === 'default' ? ' is-default' : ''}"></span><span class="rank-name" title="${esc(item.label)}">${esc(item.label)}</span><span class="rank-val">${fmtNum(item.clicks)}</span></div>
        <div class="progress"><span style="width:${barPct(item.clicks, max)}%"></span></div>
      </div>`,
    )
    .join('')}</div>`;
}

function renderClicksTable(items, { showCampaign = false, emptyText = 'Переходов пока нет' } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return emptyMini(emptyText, true);
  const rows = list
    .map((click) => {
      const meta = DEVICE_META[click.device] || { singular: click.device, icon: 'monitor' };
      const fullTime = formatFullDateTime(click.createdAt);
      return `<tr>
        <td class="cell-time" title="${esc(fullTime)}">${esc(formatDateTime(click.createdAt))}</td>
        ${showCampaign ? `<td><a class="table-campaign" href="#/campaigns/${click.campaignId}">${esc(click.campaignName || 'Кампания')}</a></td>` : ''}
        <td><span class="geo-cell">${geoBadge(click.country)}<span>${esc(countryInfo(click.country).name)}</span></span></td>
        <td><span class="dev-inline">${icon(meta.icon, 15)}<span>${esc(meta.singular)}</span></span></td>
        <td><div class="cell-stack"><span>${esc(prettyBrowser(click.browser))}</span><small>${esc(prettyOs(click.os))}</small></div></td>
        <td><span class="rule-pill${click.ruleId === 'default' ? ' is-default' : ''}" title="${esc(click.ruleLabel)}">${esc(click.ruleLabel)}</span></td>
        <td class="cell-dest"><a class="dest-link" href="${esc(click.destinationUrl)}" target="_blank" rel="noopener noreferrer nofollow" title="${esc(click.destinationUrl)}"><span>${esc(shortUrl(click.destinationUrl))}</span>${icon('external', 13)}</a></td>
      </tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table class="data-table clicks-table">
    <thead><tr>
      <th>Время</th>
      ${showCampaign ? '<th>Кампания</th>' : ''}
      <th>Страна</th>
      <th>Устройство</th>
      <th>Браузер / ОС</th>
      <th>Правило</th>
      <th>Направление</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function renderPagination(clicks) {
  const totalPages = Math.max(1, Math.ceil(clicks.total / clicks.limit));
  return `<div class="pagination">
    <span class="pagination-info">Страница ${clicks.page} из ${totalPages} · ${fmtNum(clicks.total)} ${clicksWord(clicks.total)}</span>
    <div class="pagination-btns">
      <button type="button" class="icon-btn" data-action="detail-page" data-page="${clicks.page - 1}"${clicks.page <= 1 ? ' disabled' : ''} aria-label="Предыдущая страница">${icon('chevron-left', 18)}</button>
      <button type="button" class="icon-btn" data-action="detail-page" data-page="${clicks.page + 1}"${clicks.page >= totalPages ? ' disabled' : ''} aria-label="Следующая страница">${icon('chevron-right', 18)}</button>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Load sequencing & generic error state                              */
/* ------------------------------------------------------------------ */

let activeLoad = 0;

function nextLoadToken() {
  activeLoad += 1;
  return activeLoad;
}

function isCurrentLoad(token) {
  return token === activeLoad;
}

function errorStateHtml(title, text, retryAction = '', retryLabel = 'Повторить') {
  return `<div class="error-state">
    <div class="error-state-ico">${icon('alert-triangle', 28)}</div>
    <h2>${esc(title)}</h2>
    <p>${esc(text)}</p>
    <div class="error-state-actions">
      ${retryAction ? `<button type="button" class="btn btn-primary" data-action="${retryAction}">${icon('refresh', 17)} ${esc(retryLabel)}</button>` : ''}
      <a class="btn btn-ghost" href="#/campaigns">${icon('arrow-left', 17)} К кампаниям</a>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Overview                                                           */
/* ------------------------------------------------------------------ */

function renderOverviewWelcome() {
  document.title = 'Обзор — Potok';
  root.innerHTML = shellHtml(
    `<section class="welcome">
      <div class="welcome-hero">
        <div class="welcome-glow glow-a"></div>
        <div class="welcome-glow glow-b"></div>
        <span class="welcome-kicker">${icon('sparkles', 15)} Potok · управление трафиком</span>
        <h1>Добро пожаловать!<br>Начните с первой кампании</h1>
        <p>Кампания — это одна короткая ссылка, которая распределяет посетителей по нужным направлениям: по стране, устройству, браузеру, языку или источнику перехода. Каждый клик фиксируется в статистике.</p>
        <div class="welcome-actions">
          <a class="btn btn-primary btn-lg" href="#/campaigns/new">${icon('plus', 18)} Создать первую кампанию</a>
          <a class="btn btn-on-dark btn-lg" href="#/campaigns">${icon('send', 17)} Мои кампании</a>
        </div>
      </div>
      <div class="welcome-steps">
        <article class="welcome-step">
          <span class="step-num">01</span>
          <span class="step-ico">${icon('route', 22)}</span>
          <h3>Создайте кампанию</h3>
          <p>Укажите название, URL по умолчанию и правила: например, «Россия + смартфон → один оффер», «остальные → другой».</p>
        </article>
        <article class="welcome-step">
          <span class="step-num">02</span>
          <span class="step-ico">${icon('link', 22)}</span>
          <h3>Запустите трафик</h3>
          <p>Скопируйте публичную ссылку вида <code>/c/ab12Cd34</code> и разместите её в рекламе, рассылке или соцсетях. Можно добавлять свои GET-параметры.</p>
        </article>
        <article class="welcome-step">
          <span class="step-num">03</span>
          <span class="step-ico">${icon('chart', 22)}</span>
          <h3>Следите за результатом</h3>
          <p>Переходы и уникальные посетители, география, устройства, браузеры и эффективность каждого правила — в реальном времени.</p>
        </article>
      </div>
      <div class="welcome-features">
        <div class="welcome-feature">${icon('shield', 18)}<div><b>Приватность по умолчанию</b><span>IP-адреса не сохраняются: уникальность считается по необратимому HMAC-хешу.</span></div></div>
        <div class="welcome-feature">${icon('zap', 18)}<div><b>Без внешних сервисов</b><span>Гео-база работает локально, панель не зависит от CDN и сторонних API.</span></div></div>
        <div class="welcome-feature">${icon('braces', 18)}<div><b>Макросы в ссылках</b><span>Подставляйте click_id, страну, устройство и параметры запроса прямо в URL назначения.</span></div></div>
      </div>
    </section>`,
    'overview',
  );
  window.scrollTo(0, 0);
}

function renderOverviewScreen() {
  const data = state.overview;
  if (!data) return;
  if (!data.totals.totalCampaigns) {
    renderOverviewWelcome();
    return;
  }

  document.title = 'Обзор — Potok';
  const { period, totals, previous } = data;
  const topCampaigns = data.campaigns || [];
  const maxCampaignClicks = Math.max(1, ...topCampaigns.map((item) => item.clicks));

  const statCards = [
    statCard({
      label: 'Переходы',
      value: totals.clicks,
      iconName: 'cursor',
      tone: 'indigo',
      foot: deltaBadge(totals.clicks, previous.clicks),
    }),
    statCard({
      label: 'Уникальные посетители',
      value: totals.unique,
      iconName: 'users',
      tone: 'teal',
      foot: deltaBadge(totals.unique, previous.unique),
    }),
    statCard({
      label: 'Сегодня',
      value: totals.todayClicks,
      iconName: 'clock',
      tone: 'amber',
      foot: `<span class="stat-foot">переходов за текущие сутки</span>`,
    }),
    statCard({
      label: 'Активные кампании',
      value: totals.activeCampaigns,
      iconName: 'send',
      tone: 'rose',
      foot: `<span class="stat-foot">всего кампаний: ${fmtNum(totals.totalCampaigns)}</span>`,
    }),
  ].join('');

  const campaignRows = topCampaigns.length
    ? `<div class="top-list">${topCampaigns
        .map(
          (item, index) => `<a class="top-row" href="#/campaigns/${item.id}">
            <span class="top-rank">${index + 1}</span>
            <span class="top-main">
              <span class="top-name">${esc(item.name)}</span>
              <span class="top-meta"><i class="dot ${item.status === 'active' ? 'dot-on' : 'dot-off'}"></i>${item.status === 'active' ? 'Активна' : 'На паузе'} · ${fmtNum(item.unique)} уник.</span>
              <span class="progress progress-sm"><span style="width:${barPct(item.clicks, maxCampaignClicks)}%"></span></span>
            </span>
            <span class="top-val">${fmtNum(item.clicks)}<small>${clicksWord(item.clicks)}</small></span>
            ${icon('chevron-right', 16, 'top-arrow')}
          </a>`,
        )
        .join('')}</div>`
    : emptyMini('Кампаний пока нет', true);

  const content = `
  ${pageHead(
    'Обзор',
    `Сводка по всем кампаниям за период ${formatDayRange(period.from, period.to)}`,
    `${periodControl(state.overviewDays, 'overview')}<a class="btn btn-primary" href="#/campaigns/new">${icon('plus', 17)} Новая кампания</a>`,
  )}

  <section class="stats-grid" aria-label="Ключевые показатели">${statCards}</section>

  <section class="card chart-card">
    <div class="card-head">
      <div>
        <h2 class="card-title">Динамика трафика</h2>
        <p class="card-sub">Переходы и уникальные посетители по дням</p>
      </div>
      <div class="chart-legend">
        <span><i class="legend-dot primary"></i>Переходы</span>
        <span><i class="legend-dot teal"></i>Уникальные</span>
      </div>
    </div>
    ${renderChart(data.series)}
  </section>

  <section class="grid-2">
    <div class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Топ кампаний</h2>
          <p class="card-sub">По числу переходов за период</p>
        </div>
        <a class="link-more" href="#/campaigns">Все кампании ${icon('arrow-right', 15)}</a>
      </div>
      ${campaignRows}
    </div>
    <div class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">География</h2>
          <p class="card-sub">Страны по числу переходов</p>
        </div>
        <span class="card-ico">${icon('globe', 18)}</span>
      </div>
      ${renderGeoList(data.countries)}
    </div>
  </section>

  <section class="grid-2">
    <div class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Устройства</h2>
          <p class="card-sub">Распределение посетителей</p>
        </div>
        <span class="card-ico">${icon('smartphone', 18)}</span>
      </div>
      ${renderDeviceList(data.devices, totals.clicks)}
    </div>
    <div class="card card-insight">
      <div class="insight-ico">${icon('zap', 22)}</div>
      <h2 class="card-title">Что дальше?</h2>
      <p class="insight-text">Создайте отдельную кампанию под каждый рекламный канал, чтобы сравнивать источники и быстрее находить связки, которые работают.</p>
      <a class="btn btn-secondary" href="#/campaigns/new">${icon('plus', 16)} Создать кампанию</a>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <div>
        <h2 class="card-title">Последние переходы</h2>
        <p class="card-sub">Самое свежее — сверху · показаны последние 8</p>
      </div>
    </div>
    ${renderClicksTable(data.recent, { showCampaign: true, emptyText: 'За выбранный период переходов ещё не было' })}
  </section>`;

  root.innerHTML = shellHtml(content, 'overview');
  bindChart();
}

async function loadOverview() {
  const token = nextLoadToken();
  showLoadingShell('overview', 'Считаем статистику…');
  try {
    const data = await api(`/overview?days=${state.overviewDays}`);
    if (!isCurrentLoad(token)) return;
    state.overview = data;
    renderOverviewScreen();
  } catch (error) {
    if (!isCurrentLoad(token)) return;
    state.overview = null;
    document.title = 'Обзор — Potok';
    root.innerHTML = shellHtml(
      errorStateHtml('Не удалось загрузить статистику', error.message || 'Попробуйте обновить страницу.', 'retry-overview'),
      'overview',
    );
  }
}

/* ------------------------------------------------------------------ */
/* Campaigns list                                                     */
/* ------------------------------------------------------------------ */

function campaignMatchesFilter(campaign, filter) {
  if (filter === 'active') return campaign.status === 'active';
  if (filter === 'paused') return campaign.status === 'paused';
  return true;
}

function campaignMatchesSearch(campaign, search) {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  return (
    campaign.name.toLowerCase().includes(query) ||
    campaign.publicId.toLowerCase().includes(query) ||
    campaign.defaultUrl.toLowerCase().includes(query)
  );
}

function filteredCampaigns() {
  return state.campaigns.filter(
    (item) => campaignMatchesFilter(item, state.campaignFilter) && campaignMatchesSearch(item, state.campaignSearch),
  );
}

function campaignRowsHtml() {
  const items = filteredCampaigns();
  if (!items.length) {
    const hasAny = state.campaigns.length > 0;
    return `<div class="empty-state">
      <div class="empty-state-ico">${icon(hasAny ? 'search' : 'send', 26)}</div>
      <h3>${hasAny ? 'Ничего не найдено' : 'Кампаний пока нет'}</h3>
      <p>${hasAny ? 'Попробуйте изменить запрос или выбрать другой фильтр.' : 'Создайте первую кампанию — это займёт меньше минуты.'}</p>
      ${hasAny ? `<button type="button" class="btn btn-ghost" data-action="reset-campaign-filters">${icon('refresh', 16)} Сбросить фильтры</button>` : `<a class="btn btn-primary" href="#/campaigns/new">${icon('plus', 17)} Создать кампанию</a>`}
    </div>`;
  }
  const rows = items
    .map((campaign) => {
      const active = campaign.status === 'active';
      return `<tr>
        <td class="cell-campaign">
          <div class="camp-cell">
            <span class="camp-ico${active ? '' : ' is-paused'}">${icon('send', 17)}</span>
            <div class="camp-text">
              <a class="camp-name" href="#/campaigns/${campaign.id}">${esc(campaign.name)}</a>
              <span class="camp-id">/c/${esc(campaign.publicId)}</span>
            </div>
          </div>
        </td>
        <td>${statusBadge(campaign.status)}</td>
        <td class="cell-num"><span class="num-main">${fmtNum(campaign.rulesCount)}</span><span class="num-sub">${rulesWord(campaign.rulesCount)}</span></td>
        <td class="cell-num">
          <button type="button" class="copy-chip" data-action="copy-url" data-id="${campaign.id}" title="Скопировать публичную ссылку">${icon('link', 14)}<span>/c/${esc(campaign.publicId)}</span>${icon('copy', 13)}</button>
        </td>
        <td class="cell-num"><span class="num-main">${fmtNum(campaign.clicksTotal)}</span><span class="num-sub">сегодня +${fmtNum(campaign.clicksToday)}</span></td>
        <td class="cell-num"><span class="num-main">${fmtNum(campaign.uniqueTotal)}</span><span class="num-sub">уникальных</span></td>
        <td class="cell-date">${esc(formatFullDateTime(campaign.createdAt))}</td>
        <td class="cell-actions">
          <div class="row-actions">
            <a class="icon-btn" href="#/campaigns/${campaign.id}" title="Статистика" aria-label="Статистика кампании ${esc(campaign.name)}">${icon('chart', 17)}</a>
            <a class="icon-btn" href="#/campaigns/${campaign.id}/edit" title="Редактировать" aria-label="Редактировать кампанию ${esc(campaign.name)}">${icon('edit', 17)}</a>
            <button type="button" class="icon-btn" data-action="toggle-status" data-id="${campaign.id}" data-status="${active ? 'paused' : 'active'}" title="${active ? 'Поставить на паузу' : 'Запустить'}">${icon(active ? 'pause' : 'play', 17)}</button>
            <button type="button" class="icon-btn icon-btn-danger" data-action="delete-campaign" data-id="${campaign.id}" title="Удалить" aria-label="Удалить кампанию ${esc(campaign.name)}">${icon('trash', 17)}</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table class="data-table campaigns-table">
    <thead><tr>
      <th>Кампания</th>
      <th>Статус</th>
      <th>Правила</th>
      <th>Публичная ссылка</th>
      <th>Переходы</th>
      <th>Уникальные</th>
      <th>Создана</th>
      <th><span class="sr-only">Действия</span></th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function campaignListSubtitle() {
  const total = state.campaigns.length;
  if (!total) return 'Создайте кампанию и получите короткую публичную ссылку для трафика';
  const active = state.campaigns.filter((item) => item.status === 'active').length;
  return `Всего ${fmtNum(total)} ${plural(total, 'кампания', 'кампании', 'кампаний')} · активных ${fmtNum(active)}`;
}

function updateCampaignListRegion() {
  const region = document.getElementById('campaign-list-region');
  if (!region) return;
  region.innerHTML = campaignRowsHtml();
  const subtitle = root.querySelector('.page-head-text p');
  if (subtitle) subtitle.textContent = campaignListSubtitle();
  const total = state.campaigns.length;
  const counts = {
    all: total,
    active: state.campaigns.filter((item) => item.status === 'active').length,
    paused: state.campaigns.filter((item) => item.status === 'paused').length,
  };
  root.querySelectorAll('[data-campaign-filter]').forEach((button) => {
    const key = button.dataset.campaignFilter;
    const active = key === state.campaignFilter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    const badge = button.querySelector('.seg-count');
    if (badge) badge.textContent = fmtNum(counts[key] || 0);
  });
}

function renderCampaignsScreen() {
  document.title = 'Кампании — Potok';
  const search = state.campaignSearch;
  const content = `
  ${pageHead(
    'Кампании',
    campaignListSubtitle(),
    `<a class="btn btn-primary" href="#/campaigns/new">${icon('plus', 17)} Новая кампания</a>`,
  )}
  <section class="card card-flush">
    <div class="toolbar">
      <div class="search-box">
        ${icon('search', 17)}
        <input id="campaign-search" type="search" placeholder="Поиск по названию или ссылке…" value="${esc(search)}" autocomplete="off" aria-label="Поиск кампаний">
      </div>
      <div class="segmented segmented-counts" role="group" aria-label="Фильтр по статусу">
        <button type="button" class="seg-btn${state.campaignFilter === 'all' ? ' active' : ''}" data-action="campaign-filter" data-campaign-filter="all">Все <span class="seg-count">${fmtNum(state.campaigns.length)}</span></button>
        <button type="button" class="seg-btn${state.campaignFilter === 'active' ? ' active' : ''}" data-action="campaign-filter" data-campaign-filter="active">Активные <span class="seg-count">0</span></button>
        <button type="button" class="seg-btn${state.campaignFilter === 'paused' ? ' active' : ''}" data-action="campaign-filter" data-campaign-filter="paused">На паузе <span class="seg-count">0</span></button>
      </div>
    </div>
    <div id="campaign-list-region">${campaignRowsHtml()}</div>
  </section>`;
  root.innerHTML = shellHtml(content, 'campaigns');
  updateCampaignListRegion();
}

async function loadCampaigns() {
  const token = nextLoadToken();
  showLoadingShell('campaigns', 'Загружаем кампании…');
  try {
    const data = await api('/campaigns');
    if (!isCurrentLoad(token)) return;
    state.campaigns = Array.isArray(data.items) ? data.items : [];
    renderCampaignsScreen();
  } catch (error) {
    if (!isCurrentLoad(token)) return;
    document.title = 'Кампании — Potok';
    root.innerHTML = shellHtml(
      errorStateHtml('Не удалось загрузить кампании', error.message || 'Попробуйте обновить страницу.', 'retry-campaigns'),
      'campaigns',
    );
  }
}

/* ------------------------------------------------------------------ */
/* Campaign detail                                                    */
/* ------------------------------------------------------------------ */

function renderDetailScreen() {
  const detail = state.detail;
  if (!detail) return;
  const { campaign, stats, clicks } = detail;
  const active = campaign.status === 'active';
  document.title = `${campaign.name} — Potok`;

  const browserOs = `
    <div class="sub-block">
      <div class="sub-title">Браузеры</div>
      ${renderBarList(stats.browsers, (item) => prettyBrowser(item.browser), 'Нет данных')}
    </div>
    <div class="sub-block">
      <div class="sub-title">Операционные системы</div>
      ${renderBarList(stats.os, (item) => prettyOs(item.os), 'Нет данных')}
    </div>`;

  const content = `
  <div class="page-head detail-head">
    <div class="page-head-text">
      <div class="crumbs">
        <a href="#/campaigns">${icon('arrow-left', 15)} Кампании</a>
        <span class="crumb-sep">/</span>
        <span class="crumb-current">${esc(campaign.name)}</span>
      </div>
      <div class="title-row">
        <h1>${esc(campaign.name)}</h1>
        ${statusBadge(campaign.status)}
      </div>
      <p>Создана ${esc(formatFullDateTime(campaign.createdAt))} · обновлена ${esc(formatFullDateTime(campaign.updatedAt))}</p>
    </div>
    <div class="page-actions detail-actions">
      ${periodControl(state.detailDays, 'detail')}
      <button type="button" class="btn btn-secondary" data-action="open-tester">${icon('route', 17)} Проверить маршрут</button>
      <a class="btn btn-secondary" href="#/campaigns/${campaign.id}/edit">${icon('edit', 17)} Редактировать</a>
      <button type="button" class="icon-btn icon-btn-bordered" data-action="toggle-status" data-id="${campaign.id}" data-status="${active ? 'paused' : 'active'}" title="${active ? 'Поставить на паузу' : 'Запустить кампанию'}" aria-label="${active ? 'Поставить на паузу' : 'Запустить кампанию'}">${icon(active ? 'pause' : 'play', 18)}</button>
      <button type="button" class="icon-btn icon-btn-bordered icon-btn-danger" data-action="delete-campaign" data-id="${campaign.id}" title="Удалить кампанию" aria-label="Удалить кампанию">${icon('trash', 18)}</button>
    </div>
  </div>

  <section class="url-card${active ? '' : ' is-paused'}">
    <div class="url-card-main">
      <div class="url-label-row">
        <span class="url-label">Публичная ссылка кампании</span>
        ${active ? '<span class="live-pill"><i></i>Принимает трафик</span>' : '<span class="paused-pill"><i></i>Ссылка отключена</span>'}
      </div>
      <div class="url-line">
        <code class="public-url">${esc(campaign.publicUrl)}</code>
        <button type="button" class="btn btn-primary btn-sm" data-action="copy-url" data-id="${campaign.id}">${icon('copy', 16)} Копировать</button>
      </div>
      ${active ? '' : `<div class="url-warning">${icon('alert-triangle', 16)}<span>Кампания на паузе: ссылка возвращает 404, новые переходы не записываются. Статистика сохранена.</span></div>`}
    </div>
    <div class="url-card-side">
      <div class="url-side-item"><span>Правил</span><b>${fmtNum(campaign.rules.length)}</b></div>
      <div class="url-side-item"><span>URL по умолчанию</span><a href="${esc(campaign.defaultUrl)}" target="_blank" rel="noopener noreferrer nofollow" title="${esc(campaign.defaultUrl)}">${esc(shortUrl(campaign.defaultUrl))}</a></div>
    </div>
  </section>

  <section class="stats-grid" aria-label="Показатели кампании">
    ${statCard({
      label: 'Переходы за период',
      value: stats.clicks,
      iconName: 'cursor',
      tone: 'indigo',
      foot: deltaBadge(stats.clicks, stats.previous.clicks),
    })}
    ${statCard({
      label: 'Уникальные за период',
      value: stats.unique,
      iconName: 'users',
      tone: 'teal',
      foot: deltaBadge(stats.unique, stats.previous.unique),
    })}
    ${statCard({
      label: 'Сегодня',
      value: stats.todayClicks,
      iconName: 'clock',
      tone: 'amber',
      foot: '<span class="stat-foot">переходов за текущие сутки</span>',
    })}
    ${statCard({
      label: 'За всё время',
      value: stats.allTimeClicks,
      iconName: 'layers',
      tone: 'rose',
      foot: `<span class="stat-foot">${fmtNum(stats.allTimeUnique)} уникальных посетителей</span>`,
    })}
  </section>

  <section class="detail-chart-grid">
    <div class="card chart-card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Динамика трафика</h2>
          <p class="card-sub">${esc(formatDayRange(stats.period.from, stats.period.to))} · переходы и уникальные по дням</p>
        </div>
        <div class="chart-legend">
          <span><i class="legend-dot primary"></i>Переходы</span>
          <span><i class="legend-dot teal"></i>Уникальные</span>
        </div>
      </div>
      ${renderChart(stats.series)}
    </div>
    <div class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">По правилам</h2>
          <p class="card-sub">Какое правило сработало</p>
        </div>
        <span class="card-ico">${icon('route', 18)}</span>
      </div>
      ${renderRuleList(stats.rules)}
    </div>
  </section>

  <section class="grid-3">
    <div class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">География</h2>
          <p class="card-sub">Страны за период</p>
        </div>
        <span class="card-ico">${icon('globe', 18)}</span>
      </div>
      ${renderGeoList(stats.countries)}
    </div>
    <div class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Устройства</h2>
          <p class="card-sub">Типы устройств</p>
        </div>
        <span class="card-ico">${icon('smartphone', 18)}</span>
      </div>
      ${renderDeviceList(stats.devices, stats.clicks)}
    </div>
    <div class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Браузеры и ОС</h2>
          <p class="card-sub">Техника посетителей</p>
        </div>
        <span class="card-ico">${icon('layers', 18)}</span>
      </div>
      ${browserOs}
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <div>
        <h2 class="card-title">Переходы</h2>
        <p class="card-sub">Детальный журнал за выбранный период</p>
      </div>
    </div>
    ${renderClicksTable(clicks.items, { emptyText: 'За выбранный период переходов не было' })}
    ${clicks.total > 0 ? renderPagination(clicks) : ''}
  </section>`;

  root.innerHTML = shellHtml(content, 'campaigns');
  bindChart();
}

async function loadDetail(id, { page = 1, silent = false } = {}) {
  const token = nextLoadToken();
  const previousId = state.detailCampaignId;
  if (!silent || previousId !== id) showLoadingShell('campaigns', 'Загружаем кампанию…');
  try {
    const data = await api(`/campaigns/${id}?days=${state.detailDays}&page=${page}`);
    if (!isCurrentLoad(token)) return;
    // Deleting clicks between requests may leave the page out of range — step back.
    if (data.clicks.total > 0 && data.clicks.items.length === 0 && data.clicks.page > 1) {
      const lastPage = Math.max(1, Math.ceil(data.clicks.total / data.clicks.limit));
      return loadDetail(id, { page: Math.min(lastPage, data.clicks.page - 1), silent: true });
    }
    state.detail = data;
    state.detailCampaignId = id;
    renderDetailScreen();
  } catch (error) {
    if (!isCurrentLoad(token)) return;
    state.detail = null;
    state.detailCampaignId = null;
    document.title = 'Кампания — Potok';
    if (error.status === 404) {
      root.innerHTML = shellHtml(
        `<div class="error-state">
          <div class="error-state-ico">${icon('alert-triangle', 28)}</div>
          <h2>Кампания не найдена</h2>
          <p>Возможно, она была удалена или ссылка на неё устарела.</p>
          <div class="error-state-actions"><a class="btn btn-primary" href="#/campaigns">${icon('arrow-left', 17)} К списку кампаний</a></div>
        </div>`,
        'campaigns',
      );
    } else {
      root.innerHTML = shellHtml(
        errorStateHtml('Не удалось загрузить кампанию', error.message || 'Попробуйте обновить страницу.', 'retry-detail'),
        'campaigns',
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* Modal helpers                                                      */
/* ------------------------------------------------------------------ */

function openDialog(innerHtml, { className = '', onClose = null } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = `modal ${className}`.trim();
  dialog.innerHTML = `<div class="modal-card">${innerHtml}</div>`;
  document.body.appendChild(dialog);
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (typeof onClose === 'function') onClose();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.showModal();
  return dialog;
}

function closeDialogFrom(el) {
  const dialog = el && el.closest ? el.closest('dialog') : null;
  if (dialog) dialog.close();
}

/* ------------------------------------------------------------------ */
/* Campaign editor                                                    */
/* ------------------------------------------------------------------ */

const MAX_RULES = 50;
const MACRO_HELP = [
  { token: '{click_id}', text: 'Уникальный ID перехода (16 hex-символов)' },
  { token: '{campaign_id}', text: 'Публичный ID кампании из ссылки /c/…' },
  { token: '{country}', text: 'Код страны посетителя: RU, US, DE…' },
  { token: '{device}', text: 'Тип устройства: mobile, desktop, tablet, bot' },
  { token: '{os}', text: 'Операционная система: Android, iOS, Windows…' },
  { token: '{browser}', text: 'Браузер: Chrome, Safari, Edge, Firefox…' },
  { token: '{lang}', text: 'Основной язык браузера: ru, en, de…' },
  { token: '{referrer}', text: 'Адрес страницы-источника перехода' },
  { token: '{param.NAME}', text: 'GET-параметр из ссылки кампании, например {param.sub1}' },
];

const DEVICE_LABELS = { mobile: 'Смартфон', desktop: 'Компьютер', tablet: 'Планшет', bot: 'Бот / скрипт' };
const OS_LABELS = { Android: 'Android', iOS: 'iOS', Windows: 'Windows', macOS: 'macOS', Linux: 'Linux', Other: 'Другая' };
const BROWSER_LABELS = {
  Chrome: 'Chrome',
  Safari: 'Safari',
  Edge: 'Edge',
  Firefox: 'Firefox',
  Yandex: 'Яндекс',
  Opera: 'Opera',
  Other: 'Другой',
};

function newEditorRule() {
  return {
    id: makeRuleId(),
    title: '',
    url: '',
    conditions: emptyConditions(),
    langText: '',
    refText: '',
    paramsText: '',
  };
}

function queryParamToText(item) {
  if (!item || typeof item !== 'object') return '';
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name) return '';
  const value = item.value === undefined || item.value === null ? '' : String(item.value);
  return value ? `${name}=${value}` : name;
}

function editorRuleFromCampaign(rule, index) {
  const source = rule && rule.conditions ? rule.conditions : {};
  const conditions = {
    countryMode: source.countryMode === 'exclude' ? 'exclude' : 'include',
    countries: Array.isArray(source.countries) ? source.countries.slice() : [],
    devices: Array.isArray(source.devices) ? source.devices.slice() : [],
    os: Array.isArray(source.os) ? source.os.slice() : [],
    browsers: Array.isArray(source.browsers) ? source.browsers.slice() : [],
  };
  return {
    id: rule && rule.id ? rule.id : makeRuleId(),
    title: rule && typeof rule.title === 'string' ? rule.title : '',
    url: rule && typeof rule.url === 'string' ? rule.url : '',
    conditions,
    langText: Array.isArray(source.languages) ? source.languages.join(', ') : '',
    refText: Array.isArray(source.referrerContains) ? source.referrerContains.join(', ') : '',
    paramsText: Array.isArray(source.queryParams)
      ? source.queryParams.map(queryParamToText).filter(Boolean).join(', ')
      : '',
  };
}

// Имя GET-параметра из ссылки кампании: латиница, цифры, _ . - [ ]
const QUERY_PARAM_NAME_RE = /^[A-Za-z0-9_.\-\[\]]{1,64}$/;

// Разбирает строку «utm_source=yandex, sub1» в список { name, value }.
// Записи разделяются запятой или переводом строки. Без «=» значение пустое —
// это означает «параметр должен присутствовать в ссылке».
function parseQueryParamText(text) {
  const items = [];
  const invalid = [];
  const parts = String(text == null ? '' : text)
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const eq = part.indexOf('=');
    const name = (eq === -1 ? part : part.slice(0, eq)).trim();
    const value = eq === -1 ? '' : part.slice(eq + 1).trim();
    if (!QUERY_PARAM_NAME_RE.test(name) || value.length > 300 || /[\u0000-\u001f\u007f]/.test(value)) {
      invalid.push(part);
      continue;
    }
    if (!items.some((item) => item.name === name && item.value === value)) {
      items.push({ name, value });
    }
  }
  return { items: items.slice(0, 20), invalid };
}

function newEditorState(campaign = null) {
  if (!campaign) {
    return {
      id: null,
      name: '',
      status: 'active',
      defaultUrl: '',
      rules: [],
      isNew: true,
    };
  }
  return {
    id: campaign.id,
    name: campaign.name || '',
    status: campaign.status === 'paused' ? 'paused' : 'active',
    defaultUrl: campaign.defaultUrl || '',
    rules: Array.isArray(campaign.rules) ? campaign.rules.map(editorRuleFromCampaign) : [],
    isNew: false,
  };
}

function buildEditorPayload() {
  const editor = state.editor;
  return {
    name: editor.name.trim(),
    status: editor.status,
    defaultUrl: editor.defaultUrl.trim(),
    rules: editor.rules.map((rule) => ({
      id: rule.id,
      title: rule.title.trim(),
      url: rule.url.trim(),
      conditions: {
        countryMode: rule.conditions.countries.length ? rule.conditions.countryMode : 'include',
        countries: rule.conditions.countries.slice(),
        devices: rule.conditions.devices.slice(),
        os: rule.conditions.os.slice(),
        browsers: rule.conditions.browsers.slice(),
        languages: normalizeLanguageTokens(rule.langText).slice(0, 20),
        referrerContains: dedupeStrings(splitCsv(rule.refText).map((item) => item.slice(0, 200))).slice(0, 20),
        queryParams: parseQueryParamText(rule.paramsText).items,
      },
    })),
  };
}

function validateEditor() {
  const editor = state.editor;
  const errors = {};
  const name = editor.name.trim();
  if (!name) errors.name = 'Укажите название кампании';
  else if (name.length > 80) errors.name = 'Название не должно превышать 80 символов';

  if (!validateDestinationUrl(editor.defaultUrl.trim())) {
    errors.defaultUrl = 'Укажите корректный URL, начинающийся с http:// или https:// (без пробелов)';
  }

  editor.rules.forEach((rule, index) => {
    if (rule.title.trim().length > 80) {
      errors[`rules.${index}.title`] = 'Название правила не должно превышать 80 символов';
    }
    if (!validateDestinationUrl(rule.url.trim())) {
      errors[`rules.${index}.url`] = 'Укажите корректный целевой URL, начинающийся с http:// или https:// (без пробелов)';
    }
    const badLanguages = splitCsv(rule.langText).filter((part) => normalizeLanguageTokens(part).length === 0);
    if (badLanguages.length) {
      errors[`rules.${index}.languages`] = 'Языки указываются кодами из 2–3 латинских букв через запятую: ru, en, de';
    }
    const parsedParams = parseQueryParamText(rule.paramsText);
    if (parsedParams.invalid.length) {
      errors[`rules.${index}.queryParams`] =
        'Параметры задаются как имя=значение через запятую: utm_source=yandex. Имя — латиница, цифры, _ . - [ ], значение до 300 символов';
    }
  });
  return errors;
}

function countryListShort(codes, limit = 3) {
  const names = codes.slice(0, limit).map((code) => countryInfo(code).name);
  const rest = codes.length - names.length;
  return rest > 0 ? `${names.join(', ')} +${rest}` : names.join(', ');
}

function describeRuleConditions(rule) {
  const c = rule.conditions;
  const parts = [];
  if (c.countries.length) {
    const list = countryListShort(c.countries);
    parts.push(c.countryMode === 'exclude' ? `страна — не ${list}` : `страна — ${list}`);
  }
  if (c.devices.length) parts.push(`устройство — ${c.devices.map((v) => (DEVICE_LABELS[v] || v).toLowerCase()).join(' или ')}`);
  if (c.os.length) parts.push(`ОС — ${c.os.map((v) => OS_LABELS[v] || v).join(' или ')}`);
  if (c.browsers.length) parts.push(`браузер — ${c.browsers.map((v) => BROWSER_LABELS[v] || v).join(' или ')}`);
  const langs = normalizeLanguageTokens(rule.langText);
  if (langs.length) parts.push(`язык — ${langs.join(' или ')}`);
  const refs = splitCsv(rule.refText);
  if (refs.length) parts.push(`источник содержит «${refs.join('» или «')}»`);
  const params = parseQueryParamText(rule.paramsText).items.map((item) =>
    item.value ? `${item.name}=${item.value}` : item.name,
  );
  if (params.length) parts.push(`параметр ссылки — ${params.join(' или ')}`);
  if (!parts.length) return 'Без условий — правило подходит всем посетителям';
  return `Сработает, если ${parts.join(' · ')}`;
}

function ruleSummaryHtml(rule) {
  return `${icon('info', 14)}<span>${esc(describeRuleConditions(rule))}</span>`;
}

function fieldErrorHtml(path) {
  const message = state.editorErrors && state.editorErrors[path];
  return message ? `<div class="field-error" data-error-for="${esc(path)}">${icon('alert-circle', 14)}<span>${esc(message)}</span></div>` : '';
}

function ruleCardHtml(rule, index) {
  const titlePath = `rules.${index}.title`;
  const urlPath = `rules.${index}.url`;
  const langPath = `rules.${index}.languages`;
  const paramsPath = `rules.${index}.queryParams`;
  const c = rule.conditions;
  const countryCodes = c.countries
    .slice(0, 14)
    .map((code) => `<span class="mini-code" title="${esc(countryInfo(code).name)}">${esc(code)}</span>`)
    .join('');
  const countryButtonLabel = c.countries.length
    ? `${c.countryMode === 'exclude' ? 'Кроме' : 'Выбрано'}: ${c.countries.length}`
    : 'Любая страна';

  const chipGroup = (kind, values, labels) =>
    values
      .map((value) => {
        const active = c[kind].includes(value);
        return `<button type="button" class="chip${active ? ' active' : ''}" data-action="toggle-condition" data-index="${index}" data-kind="${kind}" data-value="${esc(value)}" aria-pressed="${active}">${active ? icon('check', 13) : ''}<span>${esc(labels[value] || value)}</span></button>`;
      })
      .join('');

  return `<article class="rule-card" data-rule-card="${index}">
    <header class="rule-head">
      <span class="rule-index" title="Приоритет правила">${index + 1}</span>
      <div class="field rule-title-field${state.editorErrors && state.editorErrors[titlePath] ? ' has-error' : ''}">
        <input class="input rule-title-input" type="text" maxlength="80" data-editor-field="rule.title" data-rule-index="${index}" value="${esc(rule.title)}" placeholder="Название правила (необязательно), например «Россия — смартфоны»" aria-label="Название правила ${index + 1}" autocomplete="off">
        ${fieldErrorHtml(titlePath)}
      </div>
      <div class="rule-tools">
        <button type="button" class="icon-btn" data-action="move-rule-up" data-index="${index}" title="Переместить выше" aria-label="Переместить правило выше"${index === 0 ? ' disabled' : ''}>${icon('arrow-up', 17)}</button>
        <button type="button" class="icon-btn" data-action="move-rule-down" data-index="${index}" title="Переместить ниже" aria-label="Переместить правило ниже"${index === state.editor.rules.length - 1 ? ' disabled' : ''}>${icon('arrow-down', 17)}</button>
        <button type="button" class="icon-btn icon-btn-danger" data-action="remove-rule" data-index="${index}" title="Удалить правило" aria-label="Удалить правило ${index + 1}">${icon('trash', 17)}</button>
      </div>
    </header>

    <div class="field${state.editorErrors && state.editorErrors[urlPath] ? ' has-error' : ''}">
      <label for="rule-url-${index}">Целевой URL <span class="req">*</span></label>
      <div class="input-with-prefix">
        <span class="input-prefix">${icon('target', 16)}</span>
        <input id="rule-url-${index}" class="input" type="text" inputmode="url" data-editor-field="rule.url" data-rule-index="${index}" value="${esc(rule.url)}" placeholder="https://offer.example/landing?click_id={click_id}" autocomplete="off" spellcheck="false">
      </div>
      ${fieldErrorHtml(urlPath)}
    </div>

    <div class="rule-conditions">
      <div class="cond-head">
        <span class="cond-head-title">Условия показа</span>
        <small>${icon('info', 13)} Все заполненные условия должны выполниться одновременно (И); пустое условие — без ограничений</small>
      </div>
      <div class="cond-grid">
        <div class="cond-block">
          <div class="cond-label">${icon('globe', 14)} Страна</div>
          <div class="cond-country-row">
            <select class="select select-sm" data-editor-field="rule.countryMode" data-rule-index="${index}" aria-label="Режим выбора стран"${c.countries.length ? '' : ' disabled'}>
              <option value="include"${c.countryMode !== 'exclude' ? ' selected' : ''}>Включая выбранные</option>
              <option value="exclude"${c.countryMode === 'exclude' ? ' selected' : ''}>Исключая выбранные</option>
            </select>
            <button type="button" class="country-picker-btn${c.countries.length ? ' has-value' : ''}" data-action="open-country-picker" data-index="${index}">
              ${icon('search', 15)}<span>${esc(countryButtonLabel)}</span>${icon('chevron-down', 15)}
            </button>
          </div>
          ${c.countries.length ? `<div class="mini-codes">${countryCodes}${c.countries.length > 14 ? `<span class="mini-more">+${c.countries.length - 14}</span>` : ''}</div>` : ''}
        </div>
        <div class="cond-block">
          <div class="cond-label">${icon('smartphone', 14)} Устройство</div>
          <div class="chips">${chipGroup('devices', DEVICE_TYPES, DEVICE_LABELS)}</div>
        </div>
        <div class="cond-block">
          <div class="cond-label">${icon('monitor', 14)} Операционная система</div>
          <div class="chips">${chipGroup('os', OS_VALUES, OS_LABELS)}</div>
        </div>
        <div class="cond-block">
          <div class="cond-label">${icon('layers', 14)} Браузер</div>
          <div class="chips">${chipGroup('browsers', BROWSER_VALUES, BROWSER_LABELS)}</div>
        </div>
        <div class="cond-block${state.editorErrors && state.editorErrors[langPath] ? ' has-error' : ''}">
          <div class="cond-label">${icon('braces', 14)} Язык браузера</div>
          <input class="input input-sm" type="text" data-editor-field="rule.languages" data-rule-index="${index}" value="${esc(rule.langText)}" placeholder="ru, en" autocomplete="off" spellcheck="false" aria-label="Языки браузера">
          ${fieldErrorHtml(langPath) || '<small class="hint">Коды через запятую, 2–3 латинские буквы. Пусто — любой язык.</small>'}
        </div>
        <div class="cond-block">
          <div class="cond-label">${icon('external', 14)} Источник перехода (referrer)</div>
          <input class="input input-sm" type="text" data-editor-field="rule.referrer" data-rule-index="${index}" value="${esc(rule.refText)}" placeholder="yandex., google., t.me" autocomplete="off" spellcheck="false" aria-label="Подстроки referrer">
          <small class="hint">Подстроки адреса страницы-источника через запятую. Пусто — любой источник.</small>
        </div>
        <div class="cond-block cond-block-wide${state.editorErrors && state.editorErrors[paramsPath] ? ' has-error' : ''}">
          <div class="cond-label">${icon('tag', 14)} Свой параметр ссылки (GET)</div>
          <input class="input input-sm" type="text" data-editor-field="rule.params" data-rule-index="${index}" value="${esc(rule.paramsText)}" placeholder="utm_source=yandex, sub1=vip" autocomplete="off" spellcheck="false" aria-label="GET-параметры ссылки">
          ${fieldErrorHtml(paramsPath) || '<small class="hint">Пары <code>имя=значение</code> через запятую — из части после «?» в ссылке кампании. Без «=» достаточно самого факта наличия параметра. Несколько значений одного имени работают по «или», разные имена — одновременно.</small>'}
        </div>
      </div>
      <div class="rule-summary" data-rule-summary="${index}">${ruleSummaryHtml(rule)}</div>
    </div>
  </article>`;
}

function renderEditorScreen() {
  const editor = state.editor;
  if (!editor) return;
  const isEdit = Boolean(editor.id);
  document.title = `${isEdit ? 'Редактирование кампании' : 'Новая кампания'} — Potok`;
  const cancelHref = isEdit ? `#/campaigns/${editor.id}` : '#/campaigns';
  const errors = state.editorErrors || {};

  const rulesHtml = editor.rules.length
    ? `<div class="rules-list">${editor.rules.map((rule, index) => ruleCardHtml(rule, index)).join('')}</div>`
    : `<div class="empty-rules">
        <div class="empty-state-ico">${icon('route', 26)}</div>
        <b>Правил пока нет</b>
        <p>Весь трафик будет переходить на URL по умолчанию. Добавьте правило, чтобы разделять посетителей по стране, устройству, браузеру, языку или источнику.</p>
      </div>`;

  const content = `
  <div class="page-head editor-head">
    <div class="page-head-text">
      <div class="crumbs">
        <a href="${cancelHref}">${icon('arrow-left', 15)} ${isEdit ? 'К кампании' : 'Кампании'}</a>
      </div>
      <h1>${isEdit ? 'Редактирование кампании' : 'Новая кампания'}</h1>
      <p>${isEdit ? 'Изменения вступят в силу сразу после сохранения. Публичная ссылка и накопленная статистика сохранятся.' : 'Заполните основное, добавьте правила маршрутизации — и кампанию можно запускать.'}</p>
    </div>
    <div class="page-actions">
      <a class="btn btn-ghost" href="${cancelHref}">Отмена</a>
      <button type="submit" form="editor-form" class="btn btn-primary" id="editor-save-top">${icon('check', 17)} Сохранить</button>
    </div>
  </div>

  <form id="editor-form" class="editor-layout" novalidate autocomplete="off">
    <div class="editor-main">
      <section class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Основное</h2>
            <p class="card-sub">Название кампании и запасной адрес для посетителей без совпадений</p>
          </div>
        </div>
        <div class="form-grid">
          <div class="field${errors.name ? ' has-error' : ''}">
            <label for="editor-name">Название кампании <span class="req">*</span></label>
            <input id="editor-name" class="input" type="text" maxlength="80" data-editor-field="name" value="${esc(editor.name)}" placeholder="Например, Рассылка «Весна» — оффер A" autocomplete="off">
            ${fieldErrorHtml('name') || '<small class="hint">До 80 символов. Видно только в панели управления.</small>'}
          </div>
          <div class="field">
            <label>Статус кампании</label>
            <div class="status-toggle" role="group" aria-label="Статус кампании">
              <button type="button" class="status-option${editor.status === 'active' ? ' active' : ''}" data-action="set-editor-status" data-status="active" aria-pressed="${editor.status === 'active'}">${icon('play', 15)}<span><b>Активна</b><small>принимает трафик</small></span></button>
              <button type="button" class="status-option${editor.status === 'paused' ? ' active' : ''}" data-action="set-editor-status" data-status="paused" aria-pressed="${editor.status === 'paused'}">${icon('pause', 15)}<span><b>На паузе</b><small>ссылка отключена</small></span></button>
            </div>
          </div>
          <div class="field field-full${errors.defaultUrl ? ' has-error' : ''}">
            <label for="editor-default-url">URL по умолчанию <span class="req">*</span></label>
            <div class="input-with-prefix">
              <span class="input-prefix">${icon('link', 16)}</span>
              <input id="editor-default-url" class="input" type="text" inputmode="url" data-editor-field="defaultUrl" value="${esc(editor.defaultUrl)}" placeholder="https://offer.example/landing" autocomplete="off" spellcheck="false">
            </div>
            ${fieldErrorHtml('defaultUrl') || '<small class="hint">Сюда попадут посетители, которые не подошли ни под одно правило. Здесь тоже работают макросы.</small>'}
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Правила маршрутизации</h2>
            <p class="card-sub">Проверяются сверху вниз — срабатывает первое подходящее правило</p>
          </div>
          <span class="count-pill">${editor.rules.length} / ${MAX_RULES}</span>
        </div>
        ${rulesHtml}
        <button type="button" class="btn btn-secondary btn-add-rule" data-action="add-rule"${editor.rules.length >= MAX_RULES ? ' disabled' : ''}>${icon('plus', 17)} Добавить правило</button>
        ${editor.rules.length >= MAX_RULES ? '<p class="rules-limit">Достигнут максимум — 50 правил в одной кампании.</p>' : ''}
      </section>

      <div class="editor-savebar">
        <span class="editor-savebar-note">${icon('shield', 15)} Данные сохраняются на вашем сервере</span>
        <div class="editor-savebar-actions">
          <a class="btn btn-ghost" href="${cancelHref}">Отмена</a>
          <button type="submit" class="btn btn-primary btn-lg" id="editor-save">${icon('check', 18)} ${isEdit ? 'Сохранить изменения' : 'Создать кампанию'}</button>
        </div>
      </div>
    </div>

    <aside class="editor-side">
      <section class="card side-card">
        <div class="side-card-head">
          <span class="side-card-ico">${icon('braces', 18)}</span>
          <div><h2 class="card-title">Макросы в ссылках</h2><p class="card-sub">Подставляются в момент перехода</p></div>
        </div>
        <p class="side-note">Вставляйте макросы в любой URL правила или в URL по умолчанию. Значения кодируются автоматически, неизвестные макросы остаются как есть.</p>
        <ul class="macro-list">
          ${MACRO_HELP.map(
            (item) => `<li><div class="macro-text"><code>${esc(item.token)}</code><span>${esc(item.text)}</span></div><button type="button" class="icon-btn icon-btn-xs" data-action="copy-macro" data-macro="${esc(item.token)}" title="Скопировать макрос" aria-label="Скопировать ${esc(item.token)}">${icon('copy', 14)}</button></li>`,
          ).join('')}
        </ul>
        <button type="button" class="macro-insert" data-action="copy-macro" data-macro="{param.sub1}"><code>{param.NAME}</code> — если параметра нет в ссылке, подставится пустая строка</button>
      </section>

      <section class="card side-card side-card-accent">
        <div class="side-card-head">
          <span class="side-card-ico">${icon('route', 18)}</span>
          <div><h2 class="card-title">Проверка маршрута</h2><p class="card-sub">Тест без реального перехода</p></div>
        </div>
        <p class="side-note">Задайте страну, устройство, браузер и источник — Potok покажет, какое правило сработает для такого посетителя и какая ссылка получится.</p>
        <button type="button" class="btn btn-secondary btn-block" data-action="open-tester">${icon('play', 16)} Проверить текущий черновик</button>
      </section>
    </aside>
  </form>`;

  const scrollY = window.scrollY;
  root.innerHTML = shellHtml(content, 'campaigns');
  window.scrollTo(0, scrollY);
  if (state.editorFocusSelector) {
    const target = root.querySelector(state.editorFocusSelector);
    state.editorFocusSelector = null;
    if (target) {
      target.focus();
      if (typeof target.select === 'function') target.select();
    }
  }
}

async function loadEditor(id) {
  const token = nextLoadToken();
  showLoadingShell('campaigns', 'Загружаем кампанию…');
  try {
    const data = await api(`/campaigns/${id}`);
    if (!isCurrentLoad(token)) return;
    state.editor = newEditorState(data.campaign);
    state.editorErrors = {};
    state.editorSaving = false;
    window.scrollTo(0, 0);
    renderEditorScreen();
  } catch (error) {
    if (!isCurrentLoad(token)) return;
    state.editor = null;
    document.title = 'Кампания — Potok';
    if (error.status === 404) {
      root.innerHTML = shellHtml(
        `<div class="error-state">
          <div class="error-state-ico">${icon('alert-triangle', 28)}</div>
          <h2>Кампания не найдена</h2>
          <p>Возможно, она была удалена. Вернитесь к списку кампаний, чтобы продолжить.</p>
          <div class="error-state-actions"><a class="btn btn-primary" href="#/campaigns">${icon('arrow-left', 17)} К списку кампаний</a></div>
        </div>`,
        'campaigns',
      );
    } else {
      root.innerHTML = shellHtml(
        errorStateHtml('Не удалось открыть кампанию', error.message || 'Попробуйте обновить страницу.', 'retry-editor'),
        'campaigns',
      );
    }
  }
}

function clearEditorError(input) {
  if (!state.editorErrors || !input) return;
  const field = input.closest('.field, .cond-block');
  if (!field) return;
  const errorEl = field.querySelector('.field-error');
  if (!errorEl) return;
  const path = errorEl.dataset.errorFor;
  if (path) delete state.editorErrors[path];
  errorEl.remove();
  field.classList.remove('has-error');
}

function refreshRuleSummary(index) {
  const editor = state.editor;
  const rule = editor && editor.rules[index];
  const el = root.querySelector(`[data-rule-summary="${index}"]`);
  if (rule && el) el.innerHTML = ruleSummaryHtml(rule);
}

function handleEditorFieldUpdate(target) {
  const editor = state.editor;
  if (!editor) return;
  const field = target.dataset.editorField;
  if (!field) return;
  const index = target.dataset.ruleIndex !== undefined ? Number(target.dataset.ruleIndex) : -1;
  const rule = index >= 0 ? editor.rules[index] : null;

  switch (field) {
    case 'name':
      editor.name = target.value;
      clearEditorError(target);
      break;
    case 'defaultUrl':
      editor.defaultUrl = target.value;
      clearEditorError(target);
      break;
    case 'rule.title':
      if (rule) {
        rule.title = target.value;
        clearEditorError(target);
      }
      break;
    case 'rule.url':
      if (rule) {
        rule.url = target.value;
        clearEditorError(target);
      }
      break;
    case 'rule.languages':
      if (rule) {
        rule.langText = target.value;
        clearEditorError(target);
        refreshRuleSummary(index);
      }
      break;
    case 'rule.referrer':
      if (rule) {
        rule.refText = target.value;
        refreshRuleSummary(index);
      }
      break;
    case 'rule.params':
      if (rule) {
        rule.paramsText = target.value;
        clearEditorError(target);
        refreshRuleSummary(index);
      }
      break;
    default:
      break;
  }
}

function handleEditorSelectChange(target) {
  const editor = state.editor;
  if (!editor || target.dataset.editorField !== 'rule.countryMode') return false;
  const rule = editor.rules[Number(target.dataset.ruleIndex)];
  if (!rule) return false;
  rule.conditions.countryMode = target.value === 'exclude' ? 'exclude' : 'include';
  state.editorFocusSelector = `[data-rule-card="${Number(target.dataset.ruleIndex)}"] [data-action="open-country-picker"]`;
  renderEditorScreen();
  return true;
}

function focusFirstEditorError() {
  const errors = state.editorErrors || {};
  const firstPath = Object.keys(errors)[0];
  if (!firstPath) return;
  let el = null;
  if (firstPath === 'name') el = document.getElementById('editor-name');
  else if (firstPath === 'defaultUrl') el = document.getElementById('editor-default-url');
  else {
    const match = /^rules\.(\d+)\./.exec(firstPath);
    if (match) {
      const card = root.querySelector(`[data-rule-card="${match[1]}"]`);
      // Сначала ищем сам элемент ввода внутри блока с ошибкой, чтобы фокус
      // встал на поле, а не на обёртку .cond-block.
      el = card
        ? card.querySelector('.has-error input, .has-error select, .has-error textarea, input.has-error')
        : null;
    }
  }
  if (el) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
  }
}

async function saveEditor() {
  const editor = state.editor;
  if (!editor || state.editorSaving) return;
  const errors = validateEditor();
  state.editorErrors = errors;
  if (Object.keys(errors).length) {
    renderEditorScreen();
    focusFirstEditorError();
    toast('Проверьте выделенные поля формы', 'error');
    return;
  }

  state.editorSaving = true;
  const saveButtons = [document.getElementById('editor-save'), document.getElementById('editor-save-top')].filter(Boolean);
  saveButtons.forEach((button) => {
    button.disabled = true;
  });
  const mainButton = document.getElementById('editor-save');
  if (mainButton) mainButton.innerHTML = '<span class="spinner spinner-light spinner-sm"></span> Сохраняем…';

  const isEdit = Boolean(editor.id);
  const payload = buildEditorPayload();
  try {
    const data = isEdit
      ? await api(`/campaigns/${editor.id}`, { method: 'PUT', body: payload })
      : await api('/campaigns', { method: 'POST', body: payload });
    state.editor = null;
    state.editorErrors = {};
    state.editorSaving = false;
    state.detailDays = 30;
    toast(isEdit ? 'Изменения сохранены' : 'Кампания создана и готова принимать трафик');
    location.hash = `#/campaigns/${data.campaign.id}`;
  } catch (error) {
    state.editorSaving = false;
    if (error.details && error.details.length) {
      state.editorErrors = {};
      for (const item of error.details) {
        // Сервер возвращает пути вида rules.N.conditions.languages, а поля редактора
        // привязаны к ключам rules.N.languages и rules.N.queryParams.
        const path = String(item.path || '').replace(
          /^(rules\.\d+)\.conditions\.(languages|queryParams)$/,
          '$1.$2',
        );
        if (!state.editorErrors[path]) state.editorErrors[path] = item.message;
      }
      renderEditorScreen();
      focusFirstEditorError();
      toast(error.message || 'Проверьте поля формы', 'error');
    } else {
      renderEditorScreen();
      toast(error.message || 'Не удалось сохранить кампанию', 'error');
    }
  }
}

/* ------------------------------------------------------------------ */
/* Country picker dialog                                              */
/* ------------------------------------------------------------------ */

let pickerState = null;

function updatePickerMeta(dialog) {
  if (!dialog || !pickerState) return;
  const count = pickerState.selected.size;
  const countEl = dialog.querySelector('#picker-count');
  if (countEl) countEl.textContent = count ? `Выбрано стран: ${count}` : 'Ничего не выбрано — ограничения по стране не будет';
  const applyBtn = dialog.querySelector('#picker-apply');
  if (applyBtn) applyBtn.textContent = count ? `Применить (${count})` : 'Применить';
}

function renderCountryPickerList(dialog) {
  const listEl = dialog.querySelector('#country-picker-list');
  if (!listEl || !pickerState) return;
  const query = pickerState.query.trim().toLowerCase();
  const countries = state.meta.countries.filter(
    (item) => !query || item.name.toLowerCase().includes(query) || item.code.toLowerCase().includes(query),
  );
  if (!countries.length) {
    listEl.innerHTML = `<div class="picker-empty">${icon('search', 20)}<span>Страна не найдена. Попробуйте другое название или код.</span></div>`;
    return;
  }
  listEl.innerHTML = countries
    .map((item) => {
      const checked = pickerState.selected.has(item.code);
      return `<label class="picker-row${checked ? ' is-checked' : ''}">
        <input type="checkbox" data-picker-code="${esc(item.code)}"${checked ? ' checked' : ''}>
        <span class="picker-check">${icon('check', 13)}</span>
        <span class="picker-code">${esc(item.code)}</span>
        <span class="picker-name">${esc(item.name)}</span>
      </label>`;
    })
    .join('');
}

function updatePickerRowStyle(checkbox) {
  const row = checkbox.closest('.picker-row');
  if (row) row.classList.toggle('is-checked', checkbox.checked);
}

function openCountryPicker(ruleIndex) {
  const editor = state.editor;
  const rule = editor && editor.rules[ruleIndex];
  if (!rule) return;
  pickerState = {
    ruleIndex,
    selected: new Set(rule.conditions.countries),
    query: '',
  };
  const modeLabel = rule.conditions.countryMode === 'exclude' ? 'исключая выбранные' : 'включая выбранные';
  const dialog = openDialog(
    `<div class="modal-head">
      <div>
        <h2>Страны для правила ${ruleIndex + 1}</h2>
        <p class="modal-sub">Режим: <b>${modeLabel}</b>. Отметьте страны, к которым применяется условие.</p>
      </div>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Закрыть">${icon('x', 20)}</button>
    </div>
    <div class="picker-toolbar">
      <div class="search-box search-box-sm">${icon('search', 16)}<input id="country-picker-search" type="search" placeholder="Поиск по названию или коду (например, RU)…" autocomplete="off" aria-label="Поиск страны"></div>
      <button type="button" class="btn btn-ghost btn-sm" data-action="picker-clear">${icon('refresh', 15)} Сбросить</button>
    </div>
    <div class="picker-meta"><span id="picker-count"></span><span class="picker-hint">Пусто — страна не важна</span></div>
    <div class="picker-list" id="country-picker-list" role="group" aria-label="Список стран"></div>
    <div class="modal-foot">
      <button type="button" class="btn btn-ghost" data-action="close-modal">Отмена</button>
      <button type="button" class="btn btn-primary" data-action="picker-apply" id="picker-apply">Применить</button>
    </div>`,
    {
      className: 'modal-picker',
      onClose: () => {
        pickerState = null;
      },
    },
  );
  renderCountryPickerList(dialog);
  updatePickerMeta(dialog);
  const search = dialog.querySelector('#country-picker-search');
  if (search) {
    search.addEventListener('input', () => {
      if (!pickerState) return;
      pickerState.query = search.value;
      renderCountryPickerList(dialog);
    });
    search.focus();
  }
}

function applyCountryPicker(button) {
  const dialog = button.closest('dialog');
  const editor = state.editor;
  if (!dialog || !pickerState || !editor) return;
  const rule = editor.rules[pickerState.ruleIndex];
  if (rule) {
    const chosen = state.meta.countries.filter((item) => pickerState.selected.has(item.code)).map((item) => item.code);
    // Keep any codes that are not present in the meta list (should not normally happen).
    for (const code of pickerState.selected) {
      if (!chosen.includes(code)) chosen.push(code);
    }
    rule.conditions.countries = chosen;
    if (!chosen.length) rule.conditions.countryMode = 'include';
  }
  dialog.close();
  renderEditorScreen();
}

/* ------------------------------------------------------------------ */
/* Routing tester                                                     */
/* ------------------------------------------------------------------ */

function getTesterCampaign() {
  if (state.editor) {
    const payload = buildEditorPayload();
    return {
      id: state.editor.id || 0,
      publicId:
        state.detail && state.editor.id && state.detail.campaign.id === state.editor.id
          ? state.detail.campaign.publicId
          : 'demoCampaign',
      name: payload.name || 'Черновик кампании',
      defaultUrl: payload.defaultUrl,
      rules: payload.rules,
    };
  }
  if (state.detail && state.detail.campaign) return state.detail.campaign;
  return null;
}

function testerContext(campaign, tester) {
  const params = {};
  const query = String(tester.query || '').trim().replace(/^\?/, '');
  if (query) {
    try {
      for (const [key, value] of new URLSearchParams(query)) {
        if (!Object.prototype.hasOwnProperty.call(params, key)) params[key] = value;
      }
    } catch {
      // Malformed query strings simply contribute no parameters.
    }
  }
  const langs = normalizeLanguageTokens(tester.language || '');
  return {
    clickId: 'a1b2c3d4e5f60718',
    campaignId: campaign.publicId || 'demoCampaign',
    country: tester.country || null,
    device: tester.device,
    os: tester.os,
    browser: tester.browser,
    language: langs.length ? langs[0] : null,
    referrer: String(tester.referrer || '').trim(),
    params,
  };
}

function runTesterPreview() {
  const dialog = document.querySelector('dialog.modal-tester');
  const resultEl = dialog ? dialog.querySelector('#tester-result') : null;
  const campaign = getTesterCampaign();
  if (!dialog || !resultEl || !campaign || !state.tester) return;

  const tester = state.tester;
  const ctx = testerContext(campaign, tester);
  const route = resolveRoute(campaign, ctx);
  const destination = route.destination;
  const valid = validateDestinationUrl(destination);
  const template = route.template || '';

  const title = route.matched
    ? `<span class="tester-badge matched">${icon('check-circle', 15)} Правило ${route.ruleIndex + 1}</span><b>${esc(route.ruleTitle)}</b>`
    : `<span class="tester-badge default">${icon('layers', 15)} Запасной вариант</span><b>URL по умолчанию</b>`;

  const mainHtml = valid
    ? `<a class="tester-dest" href="${esc(destination)}" target="_blank" rel="noopener noreferrer nofollow">${esc(destination)}</a>`
    : destination
      ? `<code class="tester-dest is-invalid">${esc(destination)}</code>`
      : `<div class="tester-dest is-invalid">Ссылка не задана</div>`;

  const warning =
    !valid && destination
      ? `<div class="tester-warning">${icon('alert-triangle', 15)}<span>Итоговая ссылка не является корректным http(s)-адресом. Проверьте шаблон URL и макросы.</span></div>`
      : '';

  const langLabel = ctx.language || 'не определён';
  const refLabel = ctx.referrer || 'не указан';
  const countryLabel = ctx.country ? `${countryInfo(ctx.country).name} (${ctx.country})` : 'не определена';

  const chipEntries = [
    ['Страна', countryLabel],
    ['Устройство', DEVICE_LABELS[ctx.device] || ctx.device],
    ['ОС', ctx.os],
    ['Браузер', ctx.browser],
    ['Язык', langLabel],
    ['Referer', refLabel],
  ];
  const paramEntries = Object.entries(ctx.params || {});
  if (paramEntries.length) {
    chipEntries.push(['GET-параметры', paramEntries.map(([k, v]) => `${k}=${v}`).join('&')]);
  }
  const chips = chipEntries
    .map(([label, value]) => `<span class="tester-chip"><small>${esc(label)}</small><b title="${esc(value)}">${esc(value)}</b></span>`)
    .join('');

  const explanation = route.matched
    ? `Посетитель с такими параметрами подходит под правило №${route.ruleIndex + 1}. Все условия правила выполнены, поэтому сработало первое подходящее правило сверху вниз.`
    : 'Ни одно правило не подошло под параметры посетителя, поэтому сработал URL по умолчанию.';

  resultEl.innerHTML = `
    <div class="tester-result-head">${title}</div>
    <div class="tester-result-label">Итоговая ссылка</div>
    ${mainHtml}
    ${warning}
    ${template && template !== destination ? `<div class="tester-template"><span>Шаблон:</span><code>${esc(template)}</code></div>` : ''}
    <p class="tester-explain">${icon('info', 15)}<span>${esc(explanation)}</span></p>
    <div class="tester-chips">${chips}</div>
    <p class="tester-demo-note">Для примера используются click_id <code>a1b2c3d4e5f60718</code> и публичный ID кампании <code>${esc(ctx.campaignId)}</code>. Реальный переход не выполняется и в статистику не попадает.</p>`;
}

function openTester() {
  const campaign = getTesterCampaign();
  if (!campaign) {
    toast('Откройте кампанию, чтобы проверить маршрут', 'error');
    return;
  }
  state.tester = { ...state.testerDefaults };

  const countryOptions = [
    `<option value="">Не определена</option>`,
    ...state.meta.countries.map(
      (item) => `<option value="${esc(item.code)}"${state.tester.country === item.code ? ' selected' : ''}>${esc(item.name)} (${esc(item.code)})</option>`,
    ),
  ].join('');
  const deviceOptions = DEVICE_TYPES.map(
    (value) => `<option value="${esc(value)}"${state.tester.device === value ? ' selected' : ''}>${esc(DEVICE_LABELS[value] || value)}</option>`,
  ).join('');
  const osOptions = OS_VALUES.map(
    (value) => `<option value="${esc(value)}"${state.tester.os === value ? ' selected' : ''}>${esc(OS_LABELS[value] || value)}</option>`,
  ).join('');
  const browserOptions = BROWSER_VALUES.map(
    (value) => `<option value="${esc(value)}"${state.tester.browser === value ? ' selected' : ''}>${esc(BROWSER_LABELS[value] || value)}</option>`,
  ).join('');

  const dialog = openDialog(
    `<div class="modal-head">
      <div class="tester-heading">
        <span class="tester-ico">${icon('route', 20)}</span>
        <div>
          <h2>Проверка маршрута</h2>
          <p class="modal-sub">Кампания: <b>${esc(campaign.name)}</b> · подставьте параметры посетителя и посмотрите, куда он попадёт</p>
        </div>
      </div>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Закрыть">${icon('x', 20)}</button>
    </div>
    <div class="tester-body">
      <div class="tester-form">
        <div class="field">
          <label for="tester-country">Страна</label>
          <select id="tester-country" class="select" data-tester-field="country">${countryOptions}</select>
        </div>
        <div class="field">
          <label for="tester-device">Устройство</label>
          <select id="tester-device" class="select" data-tester-field="device">${deviceOptions}</select>
        </div>
        <div class="field">
          <label for="tester-os">Операционная система</label>
          <select id="tester-os" class="select" data-tester-field="os">${osOptions}</select>
        </div>
        <div class="field">
          <label for="tester-browser">Браузер</label>
          <select id="tester-browser" class="select" data-tester-field="browser">${browserOptions}</select>
        </div>
        <div class="field">
          <label for="tester-language">Язык браузера</label>
          <input id="tester-language" class="input" type="text" data-tester-field="language" value="${esc(state.tester.language)}" placeholder="ru" autocomplete="off" spellcheck="false">
        </div>
        <div class="field">
          <label for="tester-referrer">Referer</label>
          <input id="tester-referrer" class="input" type="text" data-tester-field="referrer" value="${esc(state.tester.referrer)}" placeholder="https://yandex.ru/search?text=…" autocomplete="off" spellcheck="false">
        </div>
        <div class="field field-full">
          <label for="tester-query">GET-параметры ссылки кампании</label>
          <input id="tester-query" class="input" type="text" data-tester-field="query" value="${esc(state.tester.query)}" placeholder="sub1=test&amp;utm_source=google" autocomplete="off" spellcheck="false">
          <small class="hint">То, что идёт после «?» в публичной ссылке. Доступно в URL назначения через <code>{param.NAME}</code>.</small>
        </div>
      </div>
      <div class="tester-result" id="tester-result" aria-live="polite"></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn btn-ghost" data-action="close-modal">Закрыть</button>
      <button type="button" class="btn btn-primary" data-action="tester-run">${icon('play', 16)} Подобрать маршрут</button>
    </div>`,
    {
      className: 'modal-tester',
      onClose: () => {
        state.tester = null;
      },
    },
  );

  dialog.querySelectorAll('[data-tester-field]').forEach((input) => {
    const update = () => {
      if (!state.tester) return;
      state.tester[input.dataset.testerField] = input.value;
      runTesterPreview();
    };
    input.addEventListener('input', update);
    input.addEventListener('change', update);
  });

  runTesterPreview();
}

/* ------------------------------------------------------------------ */
/* Confirm dialog                                                     */
/* ------------------------------------------------------------------ */

function confirmDialog({ title, text, confirmLabel = 'Подтвердить', danger = true, onConfirm }) {
  const dialog = openDialog(
    `<div class="modal-head">
      <div class="confirm-heading">
        <span class="confirm-ico${danger ? ' danger' : ''}">${icon(danger ? 'alert-triangle' : 'info', 22)}</span>
        <h2>${esc(title)}</h2>
      </div>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Закрыть">${icon('x', 20)}</button>
    </div>
    <div class="confirm-body"><p>${esc(text)}</p></div>
    <div class="modal-foot">
      <button type="button" class="btn btn-ghost" data-action="close-modal">Отмена</button>
      <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm>${esc(confirmLabel)}</button>
    </div>`,
    { className: 'modal-confirm' },
  );
  const confirmBtn = dialog.querySelector('[data-confirm]');
  const original = confirmBtn.innerHTML;
  setTimeout(() => {
    if (confirmBtn.isConnected) confirmBtn.focus();
  }, 30);
  confirmBtn.addEventListener('click', async () => {
    if (confirmBtn.disabled) return;
    confirmBtn.disabled = true;
    confirmBtn.innerHTML = '<span class="spinner spinner-light spinner-sm"></span> Выполняем…';
    try {
      await onConfirm();
      if (dialog.isConnected) dialog.close();
    } catch (error) {
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = original;
      toast(error.message || 'Не удалось выполнить действие', 'error');
    }
  });
}

/* ------------------------------------------------------------------ */
/* Action handlers                                                    */
/* ------------------------------------------------------------------ */

function findKnownCampaign(id) {
  if (state.detail && state.detail.campaign && state.detail.campaign.id === id) return state.detail.campaign;
  return state.campaigns.find((item) => item.id === id) || null;
}

async function handleCopyUrl(button) {
  const id = Number(button.dataset.id);
  const campaign = findKnownCampaign(id);
  if (!campaign) {
    toast('Не удалось найти ссылку кампании', 'error');
    return;
  }
  const ok = await copyText(campaign.publicUrl);
  if (ok) toast('Публичная ссылка скопирована');
  else toast('Не удалось скопировать ссылку — выделите её вручную', 'error');
}

function handleToggleCondition(button) {
  const editor = state.editor;
  if (!editor) return;
  const index = Number(button.dataset.index);
  const kind = button.dataset.kind;
  const value = button.dataset.value;
  const rule = editor.rules[index];
  if (!rule || !Array.isArray(rule.conditions[kind])) return;

  const list = rule.conditions[kind];
  const position = list.indexOf(value);
  const active = position === -1;
  if (active) list.push(value);
  else list.splice(position, 1);

  button.classList.toggle('active', active);
  button.setAttribute('aria-pressed', String(active));
  const label = button.querySelector('span');
  const labelText = label ? label.textContent : value;
  button.innerHTML = `${active ? icon('check', 13) : ''}<span>${esc(labelText)}</span>`;
  refreshRuleSummary(index);
}

async function handleToggleStatus(button) {
  if (button.dataset.busy === '1') return;
  const id = Number(button.dataset.id);
  const nextStatus = button.dataset.status;
  const previousStatus = nextStatus === 'active' ? 'paused' : 'active';
  button.dataset.busy = '1';
  button.disabled = true;
  try {
    const data = await api(`/campaigns/${id}/status`, { method: 'PATCH', body: { status: nextStatus } });
    const updated = data.campaign;
    const listIndex = state.campaigns.findIndex((item) => item.id === id);
    if (listIndex !== -1) {
      state.campaigns[listIndex] = { ...state.campaigns[listIndex], status: updated.status, updatedAt: updated.updatedAt };
    }
    if (state.detail && state.detail.campaign && state.detail.campaign.id === id) {
      state.detail.campaign = { ...state.detail.campaign, status: updated.status, updatedAt: updated.updatedAt };
      renderDetailScreen();
    } else {
      updateCampaignListRegion();
    }
    toast(updated.status === 'active' ? 'Кампания запущена и принимает трафик' : 'Кампания поставлена на паузу');
    void previousStatus;
  } catch (error) {
    button.dataset.busy = '';
    if (button.isConnected) button.disabled = false;
    toast(error.message || 'Не удалось изменить статус кампании', 'error');
  }
}

function handleDeleteCampaign(button) {
  const id = Number(button.dataset.id);
  const listItem = state.campaigns.find((item) => item.id === id);
  const detailItem = state.detail && state.detail.campaign && state.detail.campaign.id === id ? state.detail.campaign : null;
  const name = (listItem && listItem.name) || (detailItem && detailItem.name) || 'Без названия';
  const totalClicks = listItem ? listItem.clicksTotal : state.detail && state.detail.stats ? state.detail.stats.allTimeClicks : 0;
  const clicksText = totalClicks ? ` и вся её статистика (${fmtNum(totalClicks)} ${clicksWord(totalClicks)})` : ' и её статистика';
  const fromDetail = Boolean(detailItem);

  confirmDialog({
    title: 'Удалить кампанию?',
    text: `Кампания «${name}»${clicksText} будут удалены безвозвратно. Публичная ссылка перестанет работать. Отменить это действие нельзя.`,
    confirmLabel: 'Удалить кампанию',
    danger: true,
    onConfirm: async () => {
      await api(`/campaigns/${id}`, { method: 'DELETE' });
      state.campaigns = state.campaigns.filter((item) => item.id !== id);
      if (state.editor && state.editor.id === id) {
        state.editor = null;
        state.editorErrors = {};
      }
      toast('Кампания удалена');
      if (fromDetail) {
        state.detail = null;
        state.detailCampaignId = null;
        location.hash = '#/campaigns';
      } else {
        updateCampaignListRegion();
        closeAllDialogs();
      }
    },
  });
}

function handleRemoveRule(index) {
  const editor = state.editor;
  if (!editor || !editor.rules[index]) return;
  editor.rules.splice(index, 1);
  const nextErrors = {};
  for (const [key, value] of Object.entries(state.editorErrors || {})) {
    const match = /^rules\.(\d+)\.(.+)$/.exec(key);
    if (!match) {
      nextErrors[key] = value;
      continue;
    }
    const ruleIndex = Number(match[1]);
    if (ruleIndex === index) continue;
    nextErrors[ruleIndex > index ? `rules.${ruleIndex - 1}.${match[2]}` : key] = value;
  }
  state.editorErrors = nextErrors;
  renderEditorScreen();
}

function handleMoveRule(index, direction) {
  const editor = state.editor;
  if (!editor) return;
  const target = index + direction;
  if (target < 0 || target >= editor.rules.length) return;
  const [rule] = editor.rules.splice(index, 1);
  editor.rules.splice(target, 0, rule);
  // Error paths are index-based, so the simplest correct option is a clean slate.
  state.editorErrors = {};
  state.editorFocusSelector = `[data-rule-card="${target}"] [data-action="move-rule-${direction > 0 ? 'down' : 'up'}"]`;
  renderEditorScreen();
}

async function runLogout() {
  try {
    await api('/logout', { method: 'POST', body: {} });
  } catch {
    // Even if the request fails, return the UI to the login screen.
  }
  closeAllDialogs();
  state.user = null;
  state.overview = null;
  state.campaigns = [];
  state.detail = null;
  state.detailCampaignId = null;
  state.editor = null;
  state.editorErrors = {};
  state.loginNotice = '';
  renderLogin();
}

function handleGlobalClick(event) {
  const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
  if (!target || target.disabled) return;
  const action = target.dataset.action;

  switch (action) {
    case 'toggle-password': {
      event.preventDefault();
      const wrap = target.closest('.password-wrap');
      const input = wrap ? wrap.querySelector('input') : null;
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      target.innerHTML = icon(show ? 'eye-off' : 'eye', 18);
      target.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
      input.focus();
      break;
    }
    case 'logout':
      event.preventDefault();
      runLogout();
      break;
    case 'toggle-sidebar': {
      event.preventDefault();
      const shell = root.querySelector('.shell');
      if (shell) shell.classList.toggle('sidebar-open');
      break;
    }
    case 'close-sidebar': {
      event.preventDefault();
      const shell = root.querySelector('.shell');
      if (shell) shell.classList.remove('sidebar-open');
      break;
    }
    case 'period-overview': {
      event.preventDefault();
      const days = Number(target.dataset.days);
      if (PERIODS.includes(days) && days !== state.overviewDays) {
        state.overviewDays = days;
        loadOverview();
      }
      break;
    }
    case 'period-detail': {
      event.preventDefault();
      const days = Number(target.dataset.days);
      if (PERIODS.includes(days) && days !== state.detailDays && state.detailCampaignId) {
        state.detailDays = days;
        loadDetail(state.detailCampaignId, { page: 1 });
      }
      break;
    }
    case 'retry-overview':
      event.preventDefault();
      loadOverview();
      break;
    case 'retry-campaigns':
      event.preventDefault();
      loadCampaigns();
      break;
    case 'retry-detail':
      event.preventDefault();
      if (state.detailCampaignId || (state.route && state.route.id)) loadDetail(state.route.id || state.detailCampaignId, { page: 1 });
      else handleRoute();
      break;
    case 'retry-editor':
      event.preventDefault();
      handleRoute();
      break;
    case 'copy-url':
      event.preventDefault();
      handleCopyUrl(target);
      break;
    case 'copy-macro': {
      event.preventDefault();
      const macro = target.dataset.macro || '';
      copyText(macro).then((ok) => {
        if (ok) toast(`Макрос ${macro} скопирован`);
        else toast('Не удалось скопировать макрос', 'error');
      });
      break;
    }
    case 'campaign-filter':
      event.preventDefault();
      state.campaignFilter = target.dataset.campaignFilter || 'all';
      updateCampaignListRegion();
      break;
    case 'reset-campaign-filters': {
      event.preventDefault();
      state.campaignFilter = 'all';
      state.campaignSearch = '';
      const search = document.getElementById('campaign-search');
      if (search) search.value = '';
      updateCampaignListRegion();
      break;
    }
    case 'toggle-status':
      event.preventDefault();
      handleToggleStatus(target);
      break;
    case 'delete-campaign':
      event.preventDefault();
      handleDeleteCampaign(target);
      break;
    case 'detail-page': {
      event.preventDefault();
      const page = Number(target.dataset.page);
      if (state.detail && Number.isInteger(page) && page >= 1) {
        loadDetail(state.detail.campaign.id, { page });
      }
      break;
    }
    case 'open-tester':
      event.preventDefault();
      openTester();
      break;
    case 'tester-run':
      event.preventDefault();
      runTesterPreview();
      break;
    case 'close-modal':
      event.preventDefault();
      closeDialogFrom(target);
      break;
    case 'add-rule': {
      event.preventDefault();
      const editor = state.editor;
      if (!editor || editor.rules.length >= MAX_RULES) return;
      editor.rules.push(newEditorRule());
      state.editorFocusSelector = `[data-editor-field="rule.title"][data-rule-index="${editor.rules.length - 1}"]`;
      renderEditorScreen();
      break;
    }
    case 'remove-rule':
      event.preventDefault();
      handleRemoveRule(Number(target.dataset.index));
      break;
    case 'move-rule-up':
      event.preventDefault();
      handleMoveRule(Number(target.dataset.index), -1);
      break;
    case 'move-rule-down':
      event.preventDefault();
      handleMoveRule(Number(target.dataset.index), 1);
      break;
    case 'toggle-condition':
      event.preventDefault();
      handleToggleCondition(target);
      break;
    case 'open-country-picker':
      event.preventDefault();
      openCountryPicker(Number(target.dataset.index));
      break;
    case 'picker-clear': {
      event.preventDefault();
      const dialog = target.closest('dialog');
      if (!dialog || !pickerState) return;
      pickerState.selected.clear();
      dialog.querySelectorAll('[data-picker-code]').forEach((checkbox) => {
        checkbox.checked = false;
        updatePickerRowStyle(checkbox);
      });
      updatePickerMeta(dialog);
      break;
    }
    case 'picker-apply':
      event.preventDefault();
      applyCountryPicker(target);
      break;
    case 'set-editor-status': {
      event.preventDefault();
      if (!state.editor) return;
      const next = target.dataset.status === 'paused' ? 'paused' : 'active';
      state.editor.status = next;
      state.editorFocusSelector = `[data-action="set-editor-status"][data-status="${next}"]`;
      renderEditorScreen();
      break;
    }
    default:
      break;
  }
}

function handleGlobalInput(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.id === 'campaign-search') {
    state.campaignSearch = target.value;
    updateCampaignListRegion();
    return;
  }
  if (target.dataset && target.dataset.editorField) {
    handleEditorFieldUpdate(target);
  }
}

function handleGlobalChange(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  if (target.matches('[data-picker-code]')) {
    if (!pickerState) return;
    const code = target.dataset.pickerCode;
    if (target.checked) pickerState.selected.add(code);
    else pickerState.selected.delete(code);
    updatePickerRowStyle(target);
    updatePickerMeta(target.closest('dialog'));
    return;
  }

  if (target.dataset.editorField === 'rule.countryMode') {
    handleEditorSelectChange(target);
    return;
  }

  if (target.id === 'campaign-search') {
    state.campaignSearch = target.value;
    updateCampaignListRegion();
  }
}

function handleGlobalSubmit(event) {
  const form = event.target;
  if (form instanceof HTMLFormElement && form.id === 'editor-form') {
    event.preventDefault();
    saveEditor();
  }
}

/* ------------------------------------------------------------------ */
/* Router & bootstrap                                                 */
/* ------------------------------------------------------------------ */

function renderNotFound() {
  document.title = 'Страница не найдена — Potok';
  root.innerHTML = shellHtml(
    `<div class="error-state">
      <div class="error-state-ico">${icon('search', 28)}</div>
      <h2>Страница не найдена</h2>
      <p>Такого раздела в панели Potok нет. Возможно, ссылка устарела или в адресе опечатка.</p>
      <div class="error-state-actions"><a class="btn btn-primary" href="#/overview">${icon('overview', 17)} На обзор</a><a class="btn btn-ghost" href="#/campaigns">${icon('send', 17)} К кампаниям</a></div>
    </div>`,
    '',
  );
  window.scrollTo(0, 0);
}

function handleRoute() {
  if (!state.user) {
    renderLogin();
    return;
  }
  closeAllDialogs();
  state.tester = null;
  const route = parseRoute();
  state.route = route;

  switch (route.name) {
    case 'overview':
      state.editor = null;
      state.editorErrors = {};
      state.detail = null;
      state.detailCampaignId = null;
      loadOverview();
      break;
    case 'campaigns':
      state.editor = null;
      state.editorErrors = {};
      state.detail = null;
      state.detailCampaignId = null;
      loadCampaigns();
      break;
    case 'campaign-new':
      state.detail = null;
      state.detailCampaignId = null;
      state.editor = newEditorState(null);
      state.editorErrors = {};
      state.editorSaving = false;
      window.scrollTo(0, 0);
      renderEditorScreen();
      break;
    case 'campaign-detail':
      state.editor = null;
      state.editorErrors = {};
      if (state.detailCampaignId !== route.id) state.detailDays = 30;
      state.detail = null;
      state.detailCampaignId = null;
      loadDetail(route.id, { page: 1 });
      break;
    case 'campaign-edit':
      state.detail = null;
      state.detailCampaignId = null;
      state.editor = null;
      state.editorErrors = {};
      loadEditor(route.id);
      break;
    default:
      state.editor = null;
      state.detail = null;
      renderNotFound();
      break;
  }
}

async function loadMeta() {
  const meta = await api('/meta');
  state.meta = meta;
  state.countryMap = new Map((meta.countries || []).map((item) => [item.code, item.name]));
}

async function init() {
  document.addEventListener('click', handleGlobalClick);
  document.addEventListener('input', handleGlobalInput);
  document.addEventListener('change', handleGlobalChange);
  document.addEventListener('search', handleGlobalInput);
  document.addEventListener('submit', handleGlobalSubmit);
  window.addEventListener('hashchange', handleRoute);

  try {
    const me = await api('/me');
    state.user = me.user;
    await loadMeta();
    if (!location.hash) history.replaceState(null, '', '#/overview');
    await handleRoute();
  } catch (error) {
    if (error && error.status === 401) {
      state.loginNotice = '';
      renderLogin();
    } else {
      state.loginNotice = 'Не удалось связаться с сервером. Проверьте подключение и обновите страницу.';
      renderLogin();
    }
  }
}

init();
