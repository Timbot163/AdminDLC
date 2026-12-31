/* =========================================================
   AdminDLC — логика сайта и личного кабинета
   Без внешних зависимостей и без inline-обработчиков: всё
   вешается через addEventListener, данные выводятся через
   textContent. Так сайт работает и с CSP backend-а.
   ========================================================= */

const TOKEN_KEY = 'admindlc_token';
const POLL_INTERVAL_MS = 2000;
const FALLBACK_AVATAR = './assets/avatar-fallback.svg';

const AUTH_ERRORS = Object.freeze({
  not_configured: 'Вход через Discord ещё не настроен на сервере. Сообщите об этом владельцу AdminDLC.',
  access_denied: 'Вы отменили вход через Discord.',
  invalid_request: 'Discord вернул неполный ответ. Попробуйте войти ещё раз.',
  invalid_state: 'Сессия входа устарела. Вернитесь на сайт и попробуйте ещё раз.',
  oauth_failed: 'Не удалось подтвердить вход в Discord. Попробуйте ещё раз.',
  profile_failed: 'Не удалось получить профиль Discord. Попробуйте ещё раз.',
  discord_unavailable: 'Discord временно недоступен. Попробуйте позже.',
  invalid_ticket: 'Ссылка для входа устарела или уже использована. Войдите ещё раз.',
  rate_limited: 'Слишком много попыток входа. Подождите немного и попробуйте снова.',
});

const MSG = Object.freeze({
  staticNoApi:
    'Сайт открыт как статическая страница без подключённого сервера. Укажите адрес API (ADMIN_DLC_API_URL), чтобы включить вход через Discord и личный кабинет.',
  loginNotConfigured: 'Вход через Discord ещё не настроен на сервере. Сообщите об этом владельцу AdminDLC.',
  sessionExpired: 'Сессия истекла. Войдите через Discord ещё раз.',
  networkError: 'Не удалось связаться с сервером. Проверьте подключение и попробуйте ещё раз.',
  needLogin: 'Войдите через Discord, чтобы открыть личный кабинет.',
  loggedOut: 'Вы вышли из аккаунта.',
  codeCopied: 'Код скопирован. Вставьте его в Discord.',
  codeCopyFailed: 'Не удалось скопировать код. Выделите его и скопируйте вручную.',
  offline: 'Нет связи с сервером. Показываем последние полученные данные.',
});

const numberFormat = new Intl.NumberFormat('ru-RU');
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

const state = {
  config: { apiBaseUrl: '', staticSite: false },
  token: null,
  status: null,
  data: null,
  lastSignature: '',
  pollingTimer: null,
  clockTimer: null,
  toastTimer: null,
  requestInFlight: false,
  exchanging: false,
  lastRenderedCode: null,
  codeDismissedFor: null,
  view: 'landing',
};

// ---------- Короткие помощники ----------

function $(selector, root = document) {
  return root.querySelector(selector);
}

function $all(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function storageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* приватный режим или отключённое хранилище — просто живём без него */
  }
}

function storageRemove(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* игнорируем */
  }
}

function normalizeBaseUrl(value) {
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
}

function readConfig() {
  const raw = window.ADMIN_DLC_CONFIG && typeof window.ADMIN_DLC_CONFIG === 'object' ? window.ADMIN_DLC_CONFIG : {};
  const apiBaseUrl = normalizeBaseUrl(raw.apiBaseUrl);
  return {
    apiBaseUrl,
    staticSite: Boolean(raw.staticSite),
  };
}

function isStaticWithoutApi() {
  return !state.config.apiBaseUrl && Boolean(state.config.staticSite);
}

function apiUrl(path) {
  return `${state.config.apiBaseUrl}${path}`;
}

function formatNumber(value) {
  const numeric = Number(value);
  return numberFormat.format(Number.isFinite(numeric) ? numeric : 0);
}

function formatDate(timestamp) {
  const date = new Date(Number(timestamp));
  if (Number.isNaN(date.getTime())) return '—';
  return dateFormat.format(date);
}

function formatClock(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function ttlLabel(ttlSeconds) {
  const ttl = Number(ttlSeconds) || 0;
  if (ttl > 0 && ttl % 60 === 0) return `${ttl / 60} мин.`;
  return `${ttl} сек.`;
}

function replaceHash(hash) {
  const target = `${window.location.pathname}${window.location.search}${hash || ''}`;
  window.history.replaceState(null, '', target);
}

// ---------- Уведомления и оверлей ----------

function showToast(message, tone = 'info', duration = 4500) {
  const toast = $('#toast');
  if (!toast) return;
  window.clearTimeout(state.toastTimer);
  toast.textContent = message;
  toast.dataset.tone = tone;
  toast.hidden = false;
  state.toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, duration);
}

function hideToast() {
  const toast = $('#toast');
  if (toast) toast.hidden = true;
  window.clearTimeout(state.toastTimer);
}

function showOverlay(text) {
  const overlay = $('#auth-overlay');
  const label = $('#auth-overlay-text');
  if (label) label.textContent = text;
  if (overlay) overlay.hidden = false;
}

function hideOverlay() {
  const overlay = $('#auth-overlay');
  if (overlay) overlay.hidden = true;
}

// ---------- Публичный статус сайта ----------

function setStatusPill(stateName, text) {
  const pill = $('#server-status');
  const label = $('#server-status-text');
  if (pill) pill.dataset.state = stateName;
  if (label) label.textContent = text;
}

function applyInstallLinks(bot) {
  const guildUrl = bot && typeof bot.inviteUrl === 'string' ? bot.inviteUrl : '';
  const userUrl = bot && typeof bot.userInstallUrl === 'string' ? bot.userInstallUrl : '';
  for (const link of $all('.install-link')) {
    const kind = link.dataset.install;
    const url = kind === 'user' ? userUrl : guildUrl;
    if (url) {
      link.href = url;
      link.hidden = false;
    } else {
      link.hidden = true;
    }
  }
}

function applyTtlLabels(ttlSeconds) {
  const ttl = Number(ttlSeconds);
  if (!Number.isFinite(ttl) || ttl <= 0) return;
  const text = ttl % 60 === 0 ? String(ttl / 60) : String(ttl);
  for (const node of $all('.js-ttl-minutes')) node.textContent = text;
}

async function loadStatus() {
  if (isStaticWithoutApi()) {
    setStatusPill('static', 'API не задан');
    applyInstallLinks(null);
    return;
  }

  try {
    const response = await fetch(apiUrl('/api/public/status'), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const status = await response.json();
    state.status = status;

    if (status.enabled === false) {
      setStatusPill('off', 'AdminDLC выключен');
      applyTtlLabels(status.codeTtlSeconds);
    } else {
      setStatusPill('on', 'AdminDLC включён');
      applyTtlLabels(status.codeTtlSeconds);
    }
    applyInstallLinks(status.bot || null);
  } catch {
    setStatusPill('offline', 'Сервер недоступен');
    applyInstallLinks(null);
  }
}

// ---------- Навигация и вид ----------

function updateHeaderActions() {
  const loginButton = $('#header-login');
  const dashboardButton = $('#header-dashboard');
  const hasToken = Boolean(state.token);
  if (loginButton) loginButton.hidden = hasToken;
  if (dashboardButton) dashboardButton.hidden = !hasToken;
}

function stopPolling() {
  if (state.pollingTimer) {
    window.clearInterval(state.pollingTimer);
    state.pollingTimer = null;
  }
  if (state.clockTimer) {
    window.clearInterval(state.clockTimer);
    state.clockTimer = null;
  }
}

function startPolling() {
  if (!state.pollingTimer) {
    state.pollingTimer = window.setInterval(() => {
      if (!document.hidden) refreshMe();
    }, POLL_INTERVAL_MS);
  }
  if (!state.clockTimer) {
    state.clockTimer = window.setInterval(tickCodeTimer, 1000);
  }
}

function showLanding({ scrollTo = null } = {}) {
  state.view = 'landing';
  stopPolling();
  document.body.dataset.view = 'landing';

  const landing = $('#view-landing');
  const dashboard = $('#view-dashboard');
  if (landing) landing.hidden = false;
  if (dashboard) dashboard.hidden = true;

  document.title = 'AdminDLC — пополнение кредитов прямо в Discord';
  updateHeaderActions();

  if (scrollTo) {
    window.requestAnimationFrame(() => {
      const target = document.getElementById(scrollTo);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

function showDashboard({ scrollTop = true } = {}) {
  const firstShow = state.view !== 'dashboard';
  state.view = 'dashboard';
  document.body.dataset.view = 'dashboard';

  const landing = $('#view-landing');
  const dashboard = $('#view-dashboard');
  if (landing) landing.hidden = true;
  if (dashboard) dashboard.hidden = false;

  document.title = 'Личный кабинет — AdminDLC';
  updateHeaderActions();

  if (firstShow && scrollTop) window.scrollTo(0, 0);

  if (state.data) renderDashboard(state.data, { force: true });
  startPolling();
}

function scrollToSection(id) {
  const target = document.getElementById(id);
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const SECTION_IDS = new Set(['how', 'commands', 'cabinet']);

// ---------- Вход через Discord ----------

function startLogin() {
  if (state.token) {
    window.location.hash = '#dashboard';
    return;
  }
  if (isStaticWithoutApi()) {
    showToast(MSG.staticNoApi, 'warning', 8000);
    return;
  }
  if (state.status && state.status.siteAuthConfigured === false) {
    showToast(MSG.loginNotConfigured, 'warning', 6500);
    return;
  }
  showOverlay('Переходим в Discord…');
  window.location.assign(apiUrl('/api/auth/discord'));
}

function clearSession() {
  state.token = null;
  state.data = null;
  state.lastSignature = '';
  state.lastRenderedCode = null;
  state.codeDismissedFor = null;
  storageRemove(TOKEN_KEY);
  stopPolling();
  updateHeaderActions();
}

async function logout() {
  const token = state.token;
  clearSession();
  replaceHash('');
  showLanding();
  hideToast();
  showToast(MSG.loggedOut, 'info');

  if (token) {
    try {
      await fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      /* даже если сервер недоступен, локально мы уже вышли */
    }
  }
}

async function handleAuthRoute(params) {
  const errorCode = params.get('error');
  if (errorCode) {
    replaceHash('');
    showLanding();
    showToast(AUTH_ERRORS[errorCode] || 'Не удалось войти через Discord. Попробуйте ещё раз.', 'error', 7000);
    return;
  }

  const ticket = params.get('ticket');
  if (!ticket) {
    replaceHash('');
    route();
    return;
  }

  if (state.exchanging) return;
  state.exchanging = true;
  showOverlay('Входим в аккаунт…');

  try {
    if (isStaticWithoutApi()) throw new Error('no_api');

    const response = await fetch(apiUrl('/api/auth/exchange'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ticket }),
      signal: AbortSignal.timeout(10_000),
    });

    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || typeof payload.token !== 'string') {
      const code = payload && typeof payload.error === 'string' ? payload.error : 'exchange_failed';
      throw new Error(code);
    }

    state.token = payload.token;
    storageSet(TOKEN_KEY, state.token);
    state.data = null;
    state.lastSignature = '';
    state.lastRenderedCode = null;
    updateHeaderActions();

    replaceHash('#dashboard');
    hideOverlay();
    showDashboard();
    hideToast();
    showToast('Вход выполнен. Добро пожаловать в AdminDLC!', 'success');
    await refreshMe();
  } catch (error) {
    replaceHash('');
    showLanding();
    hideOverlay();
    const code = error instanceof Error ? error.message : '';
    showToast(AUTH_ERRORS[code] || 'Не удалось войти. Попробуйте войти через Discord ещё раз.', 'error', 7000);
  } finally {
    state.exchanging = false;
  }
}

// ---------- Загрузка личного кабинета ----------

function signatureOf(data) {
  if (!data) return '';
  const { user, access, siteCode, transactions } = data;
  return JSON.stringify({
    u: [user.id, user.username, user.displayName, user.avatarUrl, user.balance, user.registered],
    a: [access.enabled, access.banned],
    c: siteCode ? [siteCode.code, siteCode.expiresAt, siteCode.attemptsLeft] : null,
    t: transactions.map((item) => [item.id, item.amount, item.balanceAfter, item.createdAt]),
  });
}

async function refreshMe() {
  if (!state.token || state.requestInFlight) return;
  state.requestInFlight = true;

  try {
    const response = await fetch(apiUrl('/api/me'), {
      headers: { Authorization: `Bearer ${state.token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });

    if (response.status === 401) {
      clearSession();
      replaceHash('');
      showLanding();
      showToast(MSG.sessionExpired, 'warning', 6000);
      return;
    }

    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const payload = await response.json();
    if (!payload || !payload.user) throw new Error('bad_payload');

    state.data = payload;
    setOffline(false);
    renderDashboard(payload);
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      setOffline(true);
    } else {
      setOffline(true);
    }
  } finally {
    state.requestInFlight = false;
  }
}

function setOffline(isOffline) {
  const strip = $('#dash-offline');
  if (strip) strip.hidden = !isOffline;
  const text = $('#dash-offline-text');
  if (text) text.textContent = MSG.offline;
}

// ---------- Отрисовка кабинета ----------

function renderDashboard(data, { force = false } = {}) {
  const signature = signatureOf(data);
  if (!force && signature === state.lastSignature) {
    updateCodeStatusTexts();
    return;
  }
  state.lastSignature = signature;

  const enabledNow = Boolean(data.access && data.access.enabled);
  setStatusPill(enabledNow ? 'on' : 'off', enabledNow ? 'AdminDLC включён' : 'AdminDLC выключен');

  renderUser(data.user);
  renderAccess(data.access, data.user);
  renderBalance(data);
  renderCode(data);
  renderHistory(data.transactions);
}

function renderUser(user) {
  const name = $('#dash-name');
  const username = $('#dash-username');
  const userId = $('#dash-userid');
  const avatar = $('#dash-avatar');

  if (name) name.textContent = user.displayName || user.username || 'друг';
  if (username) username.textContent = `@${user.username || 'discord'}`;
  if (userId) userId.textContent = `ID ${user.id}`;

  if (avatar) {
    const nextSrc = user.avatarUrl || FALLBACK_AVATAR;
    if (avatar.getAttribute('src') !== nextSrc) avatar.setAttribute('src', nextSrc);
    avatar.onerror = () => {
      avatar.onerror = null;
      avatar.setAttribute('src', FALLBACK_AVATAR);
    };
  }
}

function renderAccess(access, user) {
  const userInfo = user || {};
  const banners = $('#dash-banners');
  if (banners) {
    banners.replaceChildren();
    if (!access.enabled) {
      banners.appendChild(buildBanner('warning', '⛔', 'AdminDLC выключен для всех пользователей', 'Пополнение временно недоступно. Код не будет выдан, пока владелец не включит сервис.'));
    }
    if (access.banned) {
      const reason = access.ban && access.ban.reason ? ` Причина: ${access.ban.reason}` : '';
      banners.appendChild(buildBanner('danger', '🔨', 'Аккаунт забанен в AdminDLC', `Вы не можете использовать бота и получать код.${reason}`));
    }
  }

  setStatusText('#status-discord', 'Подключён', 'good');
  setStatusText('#status-registered', userInfo.registered ? 'Да' : 'Нет', userInfo.registered ? 'good' : 'warn');
  setStatusText('#status-enabled', access.enabled ? 'Включён' : 'Выключен', access.enabled ? 'good' : 'warn');
  setStatusText('#status-ban', access.banned ? 'Забанен' : 'Нет ограничений', access.banned ? 'bad' : 'good');
}

function buildBanner(tone, icon, title, text) {
  const banner = el('div', `banner banner-${tone}`);
  banner.appendChild(el('span', 'banner-icon', icon));
  const body = el('div');
  body.appendChild(el('strong', '', `${title}. `));
  body.appendChild(document.createTextNode(text));
  banner.appendChild(body);
  return banner;
}

function setStatusText(selector, text, tone) {
  const node = $(selector);
  if (!node) return;
  node.textContent = text;
  node.classList.remove('is-good', 'is-bad', 'is-warn');
  if (tone) node.classList.add(`is-${tone}`);
}

function renderBalance(data) {
  const value = $('#balance-value');
  if (value) value.textContent = formatNumber(data.user.balance);

  const note = $('#balance-note');
  if (!note) return;
  const last = Array.isArray(data.transactions) && data.transactions.length > 0 ? data.transactions[0] : null;
  if (last) {
    note.textContent = `Последнее пополнение: +${formatNumber(last.amount)} · ${formatDate(last.createdAt)}`;
  } else {
    note.textContent = 'Пополнение появится здесь сразу после подтверждения кода.';
  }
}

function codeIsFresh(siteCode) {
  return Boolean(siteCode && Number(siteCode.expiresAt) > Date.now());
}

function renderCode(data) {
  const access = data.access || {};
  const siteCode = data.siteCode;
  const activeBlock = $('#site-code-active');
  const emptyBlock = $('#site-code-empty');
  const live = $('#code-live');
  const liveText = $('#code-live-text');
  const emptyTitle = $('#code-empty-title');
  const emptyText = $('#code-empty-text');

  if (!access.enabled || access.banned) {
    if (activeBlock) activeBlock.hidden = true;
    if (emptyBlock) emptyBlock.hidden = false;
    if (live) live.classList.remove('is-active');
    if (liveText) liveText.textContent = 'недоступен';
    if (emptyTitle) emptyTitle.textContent = 'Код недоступен';
    if (emptyText) {
      emptyText.replaceChildren();
      if (!access.enabled) {
        emptyText.appendChild(document.createTextNode('AdminDLC сейчас выключен для всех пользователей.'));
      } else {
        emptyText.appendChild(document.createTextNode('Аккаунт забанен, поэтому код не выдаётся.'));
      }
    }
    state.lastRenderedCode = null;
    return;
  }

  if (!siteCode) {
    showCodeEmpty(siteCode, access);
    return;
  }

  if (!codeIsFresh(siteCode)) {
    showCodeEmpty(siteCode, access, 'expired');
    return;
  }

  // Код активен — показываем блок с ячейками.
  if (emptyBlock) emptyBlock.hidden = true;
  if (activeBlock) activeBlock.hidden = false;
  if (live) live.classList.add('is-active');
  if (liveText) liveText.textContent = 'активен';

  const cells = $('#site-code-cells');
  if (cells && state.lastRenderedCode !== siteCode.code) {
    cells.replaceChildren();
    cells.classList.remove('is-fresh');
    const chars = String(siteCode.code).split('');
    chars.forEach((char, index) => {
      const cell = el('span', '', char);
      cell.style.setProperty('--i', String(index));
      cells.appendChild(cell);
    });
    cells.classList.add('is-fresh');
    // Перезапуск CSS-анимации при смене кода.
    void cells.offsetWidth;
    state.lastRenderedCode = siteCode.code;
    state.codeDismissedFor = null;
  }

  tickCodeTimer();
}

function showCodeEmpty(siteCode, access, reason = 'idle') {
  const activeBlock = $('#site-code-active');
  const emptyBlock = $('#site-code-empty');
  const live = $('#code-live');
  const liveText = $('#code-live-text');
  const emptyTitle = $('#code-empty-title');
  const emptyText = $('#code-empty-text');

  if (activeBlock) activeBlock.hidden = true;
  if (emptyBlock) emptyBlock.hidden = false;
  if (live) live.classList.remove('is-active');
  state.lastRenderedCode = null;

  if (emptyTitle) emptyTitle.textContent = reason === 'expired' ? 'Код истёк' : 'Активного кода нет';
  if (liveText) liveText.textContent = reason === 'expired' ? 'истёк' : 'ожидание';
  if (emptyText) {
    emptyText.replaceChildren();
    if (reason === 'expired') {
      emptyText.appendChild(document.createTextNode('Время действия кода вышло. Выполните '));
      emptyText.appendChild(el('code', '', '/admindlc11'));
      emptyText.appendChild(document.createTextNode(' в Discord ещё раз, чтобы получить новый.'));
    } else {
      emptyText.appendChild(document.createTextNode('Выполните '));
      emptyText.appendChild(el('code', '', '/admindlc11'));
      emptyText.appendChild(
        document.createTextNode(' в Discord. Как только бот создаст код, он появится здесь автоматически.'),
      );
    }
  }
}

function activeSiteCode() {
  const data = state.data;
  if (!data || !data.siteCode) return null;
  if (!data.access || !data.access.enabled || data.access.banned) return null;
  if (!codeIsFresh(data.siteCode)) return null;
  return data.siteCode;
}

function updateCodeStatusTexts() {
  const siteCode = activeSiteCode();
  if (!siteCode) {
    renderCode(state.data || { access: {}, siteCode: null });
    return;
  }
  tickCodeTimer();
}

function tickCodeTimer() {
  const siteCode = activeSiteCode();
  if (!siteCode) {
    // Код только что истёк — перерисуем карточку и попросим сервер прислать свежие данные.
    if (state.data && state.data.siteCode && state.codeDismissedFor !== state.data.siteCode.code) {
      state.codeDismissedFor = state.data.siteCode.code;
      renderCode(state.data);
      refreshMe();
    }
    return;
  }

  const ttlMs = Math.max(1, (Number(siteCode.ttlSeconds) || 600) * 1000);
  const remainingMs = Math.max(0, Number(siteCode.expiresAt) - Date.now());
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const fraction = Math.max(0, Math.min(1, remainingMs / ttlMs));

  const timer = $('#code-timer');
  if (timer) {
    timer.textContent = `действует ещё ${formatClock(remainingSeconds)}`;
    timer.classList.toggle('is-low', remainingSeconds <= 60);
  }

  const bar = $('#code-progress-bar');
  if (bar) bar.style.transform = `scaleX(${fraction.toFixed(4)})`;

  const progress = $('#code-progress');
  if (progress) progress.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));

  const foot = $('#code-foot');
  if (foot) {
    const attempts = Number(siteCode.attemptsLeft);
    const attemptsText = Number.isFinite(attempts) ? ` Осталось попыток ввода: ${attempts}.` : '';
    foot.textContent = `Код действует ${ttlLabel(siteCode.ttlSeconds)}.${attemptsText}`;
  }
}

function renderHistory(transactions) {
  const body = $('#history-body');
  const count = $('#history-count');
  if (!body) return;

  const items = Array.isArray(transactions) ? transactions : [];
  if (count) count.textContent = items.length > 0 ? `${items.length} из 10` : '';

  body.replaceChildren();
  if (items.length === 0) {
    const empty = el('div', 'history-empty');
    empty.appendChild(el('strong', '', 'Пополнений пока нет'));
    empty.appendChild(el('span', '', 'После первого пополнения операция появится в этой таблице.'));
    body.appendChild(empty);
    return;
  }

  const table = el('table', 'history-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  const headers = [
    ['Дата', ''],
    ['Операция', ''],
    ['Сумма', 'num'],
    ['Баланс после', 'num'],
  ];
  for (const [label, className] of headers) {
    const th = el('th', className, label);
    th.scope = 'col';
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const item of items) {
    const row = document.createElement('tr');

    const dateCell = el('td');
    dateCell.appendChild(el('span', 'history-date', formatDate(item.createdAt)));
    row.appendChild(dateCell);

    const typeCell = el('td');
    typeCell.appendChild(el('span', 'history-type', item.type === 'topup' ? 'Пополнение' : String(item.type || 'Операция')));
    row.appendChild(typeCell);

    const amountCell = el('td', 'num');
    amountCell.appendChild(el('span', 'history-amount', `+${formatNumber(item.amount)}`));
    row.appendChild(amountCell);

    const balanceCell = el('td', 'num');
    balanceCell.appendChild(el('span', 'history-balance', formatNumber(item.balanceAfter)));
    row.appendChild(balanceCell);

    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  body.appendChild(table);
}

async function copyActiveCode() {
  const siteCode = activeSiteCode();
  if (!siteCode) return;

  const text = String(siteCode.code);
  let copied = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (!copied) {
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.top = '-1000px';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      copied = document.execCommand('copy');
      document.body.removeChild(helper);
    } catch {
      copied = false;
    }
  }

  showToast(copied ? MSG.codeCopied : MSG.codeCopyFailed, copied ? 'success' : 'warning');
}

// ---------- Вкладки «Как это работает» ----------

function selectFlowTab(flow, { focus = false } = {}) {
  const tabs = $all('.flow-tab');
  for (const tab of tabs) {
    const active = tab.dataset.flow === flow;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.tabIndex = active ? 0 : -1;
    if (active && focus) tab.focus();
  }
  for (const panel of $all('.flow-panel')) {
    panel.hidden = panel.id !== `flow-${flow}`;
  }
}

function bindFlowTabs() {
  const tablist = $('.flow-tabs');
  if (!tablist) return;

  tablist.addEventListener('click', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('.flow-tab') : null;
    if (!tab) return;
    selectFlowTab(tab.dataset.flow || 'dm');
  });

  tablist.addEventListener('keydown', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('.flow-tab') : null;
    if (!tab) return;
    const tabs = $all('.flow-tab');
    const index = tabs.indexOf(tab);
    if (index < 0) return;

    let nextIndex = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else return;

    event.preventDefault();
    selectFlowTab(tabs[nextIndex].dataset.flow, { focus: true });
  });
}

// ---------- Маршрутизация по hash ----------

async function route() {
  const rawHash = window.location.hash || '';
  const hash = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;

  if (hash.startsWith('auth?')) {
    const params = new URLSearchParams(hash.slice('auth?'.length));
    await handleAuthRoute(params);
    return;
  }

  if (hash === 'dashboard') {
    if (!state.token) {
      replaceHash('');
      showLanding();
      hideToast();
      showToast(MSG.needLogin, 'info');
      return;
    }
    showDashboard();
    refreshMe();
    return;
  }

  state.view = state.view || 'landing';
  showLanding({ scrollTo: SECTION_IDS.has(hash) ? hash : null });
}

function onHashChange() {
  hideToast();
  route();
}

// ---------- Обработчики ----------

function bindGlobalActions() {
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const actionNode = target.closest('[data-action]');
    if (actionNode) {
      const action = actionNode.dataset.action;
      if (action === 'login') {
        event.preventDefault();
        startLogin();
        return;
      }
      if (action === 'dashboard') {
        event.preventDefault();
        window.location.hash = '#dashboard';
        return;
      }
      if (action === 'how-to') {
        event.preventDefault();
        replaceHash('');
        showLanding();
        window.requestAnimationFrame(() => scrollToSection('how'));
        return;
      }
      if (action === 'brand') {
        event.preventDefault();
        hideToast();
        replaceHash('');
        showLanding();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
    }

    const anchor = target.closest('a.nav-link, a[data-section], a[href^="#"]');
    if (anchor && anchor instanceof HTMLAnchorElement) {
      const href = anchor.getAttribute('href') || '';
      if (href.startsWith('#') && SECTION_IDS.has(href.slice(1))) {
        // Если мы в кабинете, сначала переключимся на главную, затем прокрутим.
        if (state.view === 'dashboard') {
          event.preventDefault();
          if (window.location.hash === href) {
            onHashChange();
          } else {
            window.location.hash = href;
          }
          return;
        }
        const id = href.slice(1);
        if (window.location.hash === href) {
          event.preventDefault();
          scrollToSection(id);
        }
      }
    }
  });

  const logoutButton = $('#logout-button');
  if (logoutButton) logoutButton.addEventListener('click', logout);

  const copyButton = $('#copy-code');
  if (copyButton) copyButton.addEventListener('click', copyActiveCode);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.view === 'dashboard' && state.token) refreshMe();
  });
}

function updateYear() {
  const year = $('#year');
  if (year) year.textContent = String(new Date().getFullYear());
}

async function init() {
  state.config = readConfig();
  state.token = storageGet(TOKEN_KEY);
  updateYear();
  updateHeaderActions();
  bindFlowTabs();
  bindGlobalActions();

  window.addEventListener('hashchange', onHashChange);

  // Пока открыта главная, раз в минуту уточняем глобальный статус сервиса.
  window.setInterval(() => {
    if (!document.hidden && state.view === 'landing' && !isStaticWithoutApi()) loadStatus();
  }, 60_000);

  await Promise.all([loadStatus(), route()]);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
