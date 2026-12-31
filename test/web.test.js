import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DISCORD_CURRENT_USER_URL,
  DISCORD_OAUTH_AUTHORIZE_URL,
  DISCORD_OAUTH_TOKEN_URL,
  LOGIN_TICKET_TTL_MS,
  SITE_SESSION_TTL_MS,
} from '../src/constants.js';
import { loadConfig } from '../src/config.js';
import { hashToken } from '../src/security.js';
import { createWebApp } from '../src/web/app.js';
import { createTestContext, OWNER_ID, TEST_SECRET, USER_ID } from './helpers.js';

const CLIENT_ID = '123456789012345678';
const FRONTEND_ORIGIN = 'http://localhost:5173';

async function startServer({ env = {}, httpClient, getBotInfo = () => null, ctx = createTestContext() } = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    SESSION_SECRET: TEST_SECRET,
    DISCORD_CLIENT_ID: CLIENT_ID,
    DISCORD_CLIENT_SECRET: 'discord-client-secret-for-tests',
    PUBLIC_URL: 'http://localhost:4100',
    FRONTEND_URL: FRONTEND_ORIGIN,
    LOG_LEVEL: 'silent',
    ...env,
  });

  const app = createWebApp({ config, store: ctx.store, dlc: ctx.dlc, logger: ctx.logger, httpClient, getBotInfo });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    config,
    ctx,
    server,
    baseUrl,
    async close() {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
      ctx.close();
    },
  };
}

function createMockDiscord({ profile, mode = 'ok' } = {}) {
  const calls = [];
  const discordProfile = profile ?? {
    id: USER_ID,
    username: 'neo',
    global_name: 'Neo',
    avatar: 'hash-avatar',
  };

  const httpClient = async (url, options = {}) => {
    calls.push({ url, options });
    if (mode === 'throw') throw new Error('network down');

    if (url === DISCORD_OAUTH_TOKEN_URL) {
      if (mode === 'token-fail') return Response.json({ error: 'invalid_grant' }, { status: 400 });
      if (mode === 'no-token') return Response.json({ token_type: 'Bearer' });
      return Response.json({ access_token: 'discord-access-token', token_type: 'Bearer', expires_in: 604800 });
    }

    if (url === DISCORD_CURRENT_USER_URL) {
      if (mode === 'profile-fail') return Response.json({ message: 'error' }, { status: 500 });
      if (mode === 'bad-profile') return Response.json({ id: 'not-a-snowflake', username: 'neo' });
      return Response.json(discordProfile);
    }

    throw new Error(`Неожиданный URL: ${url}`);
  };

  return { calls, httpClient };
}

async function beginOAuth(baseUrl) {
  const response = await fetch(`${baseUrl}/api/auth/discord`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  const setCookie = response.headers.get('set-cookie') || '';
  const cookieValue = /dlc_oauth_state=([^;]+)/.exec(setCookie)?.[1] ?? null;
  return {
    response,
    location,
    setCookie,
    cookieValue,
    state: location.searchParams.get('state'),
    cookie: `dlc_oauth_state=${cookieValue}`,
  };
}

async function oauthCallback(baseUrl, { state, cookie, code = 'oauth-code-123' }) {
  return fetch(
    `${baseUrl}/api/auth/discord/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    { redirect: 'manual', headers: cookie ? { cookie } : {} },
  );
}

function extractTicket(location) {
  assert.match(location, /^http:\/\/localhost:5173\/#auth\?ticket=/);
  return decodeURIComponent(location.split('ticket=')[1]);
}

test('статика сайта, 404 и CSP с хэшем стиля страницы 404', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());

  const home = await fetch(`${srv.baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.equal(home.headers.get('x-powered-by'), null);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');

  const html = await home.text();
  assert.ok(html.includes('AdminDLC'));
  assert.ok(html.includes('./boot.js'));
  const boot = fs.readFileSync(path.join(srv.config.siteDir, 'boot.js'), 'utf8');
  assert.ok(boot.includes('./config.js'));
  assert.ok(boot.includes('./app.js'));
  assert.ok(html.includes('./app.js') === false, 'app.js подключается из boot.js после свежего config.js');
  for (const sheet of ['./styles.css', './sections.css', './dashboard.css', './responsive.css']) {
    assert.ok(html.includes(sheet), `index.html подключает ${sheet}`);
  }
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/.test(html), false, 'в index.html нет inline-скриптов');
  assert.equal(/\sstyle="/.test(html), false, 'в index.html нет inline-стилей');

  const csp = home.headers.get('content-security-policy');
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("script-src 'self'"));
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes('https://fonts.googleapis.com'));
  assert.ok(csp.includes('https://cdn.discordapp.com'));

  const notFoundHtml = fs.readFileSync(path.join(srv.config.siteDir, '404.html'), 'utf8');
  const styleText = /<style>([\s\S]*?)<\/style>/.exec(notFoundHtml)[1];
  const styleHash = crypto.createHash('sha256').update(styleText).digest('base64');
  assert.ok(csp.includes(`'sha256-${styleHash}'`), 'CSP разрешает стиль страницы 404 по хэшу');

  for (const [file, type] of [
    ['/styles.css', /text\/css/],
    ['/app.js', /javascript/],
    ['/config.js', /javascript/],
    ['/boot.js', /javascript/],
    ['/assets/logo-mark.svg', /image\/svg\+xml/],
    ['/assets/icon-512.png', /image\/png/],
    ['/assets/favicon.svg', /image\/svg\+xml/],
    ['/assets/avatar-fallback.svg', /image\/svg\+xml/],
  ]) {
    const asset = await fetch(`${srv.baseUrl}${file}`);
    assert.equal(asset.status, 200, file);
    assert.match(asset.headers.get('content-type'), type, file);
    await asset.arrayBuffer();
  }

  const page404 = await fetch(`${srv.baseUrl}/no-such-page`);
  assert.equal(page404.status, 404);
  assert.match(page404.headers.get('content-type'), /text\/html/);
  assert.ok((await page404.text()).includes('Такой страницы нет'));

  const api404 = await fetch(`${srv.baseUrl}/api/no-such-endpoint`);
  assert.equal(api404.status, 404);
  assert.deepEqual(await api404.json(), { error: 'not_found' });
});

test('CORS: разрешены только origin сайта и backend, preflight отвечает 204', async (t) => {
  const ctx = createTestContext();
  const srv = await startServer({
    ctx,
    getBotInfo: () => ({ username: 'AdminDLC', avatarUrl: 'https://cdn.discordapp.com/avatars/1/2.png' }),
  });
  t.after(() => srv.close());

  const noOrigin = await fetch(`${srv.baseUrl}/api/public/status`);
  assert.equal(noOrigin.status, 200);
  assert.equal(noOrigin.headers.get('access-control-allow-origin'), null);
  assert.equal(noOrigin.headers.get('cache-control'), 'no-store');
  const status = await noOrigin.json();
  assert.equal(status.enabled, true);
  assert.equal(status.siteAuthConfigured, true);
  assert.equal(status.codeTtlSeconds, 600);
  assert.equal(status.maxTopup, 1_000_000_000);
  assert.deepEqual(status.bot, {
    online: true,
    username: 'AdminDLC',
    avatarUrl: 'https://cdn.discordapp.com/avatars/1/2.png',
    inviteUrl: `https://discord.com/oauth2/authorize?client_id=${CLIENT_ID}&scope=bot%20applications.commands&permissions=68608`,
    userInstallUrl: `https://discord.com/oauth2/authorize?client_id=${CLIENT_ID}&integration_type=1&scope=applications.commands`,
  });

  for (const origin of [FRONTEND_ORIGIN, 'http://localhost:4100']) {
    const allowed = await fetch(`${srv.baseUrl}/api/public/status`, { headers: { Origin: origin } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), origin);
    assert.equal(allowed.headers.get('vary'), 'Origin');
  }

  const denied = await fetch(`${srv.baseUrl}/api/public/status`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(await denied.json(), { error: 'origin_not_allowed' });

  const preflight = await fetch(`${srv.baseUrl}/api/me`, {
    method: 'OPTIONS',
    headers: {
      Origin: FRONTEND_ORIGIN,
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), FRONTEND_ORIGIN);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Authorization, Content-Type');
  assert.equal(preflight.headers.get('cache-control'), 'no-store');

  const evilPreflight = await fetch(`${srv.baseUrl}/api/me`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' },
  });
  assert.equal(evilPreflight.status, 403);

  const evilPost = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: 'a'.repeat(32) }),
  });
  assert.equal(evilPost.status, 403);
  assert.deepEqual(await evilPost.json(), { error: 'origin_not_allowed' });
  assert.equal(ctx.store.listTransactions(USER_ID).length, 0);
});

test('API: защита bearer-токеном, неверный JSON и некорректные тикеты', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());

  for (const headers of [
    {},
    { Authorization: 'Bearer short' },
    { Authorization: `Bearer ${'a'.repeat(32)}` },
    { Authorization: `Basic ${'a'.repeat(32)}` },
    { Authorization: `bearer ${'a'.repeat(32)}` },
  ]) {
    const response = await fetch(`${srv.baseUrl}/api/me`, { headers });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'unauthorized' });
  }

  const logout = await fetch(`${srv.baseUrl}/api/auth/logout`, { method: 'POST' });
  assert.equal(logout.status, 401);

  const badJson = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  assert.equal(badJson.status, 400);
  assert.deepEqual(await badJson.json(), { error: 'invalid_json' });

  for (const body of [{}, { ticket: 'too-short' }, { ticket: 12345 }, { ticket: 'a'.repeat(129) }]) {
    const response = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(await response.json(), { error: 'invalid_request' });
  }

  const unknownTicket = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: 'a'.repeat(32) }),
  });
  assert.equal(unknownTicket.status, 401);
  assert.deepEqual(await unknownTicket.json(), { error: 'invalid_ticket' });
});

test('OAuth: state + cookie, обмен кода, одноразовый ticket, /api/me и код сайта', async (t) => {
  const ctx = createTestContext();
  const mock = createMockDiscord();
  const srv = await startServer({ ctx, httpClient: mock.httpClient });
  t.after(() => srv.close());
  const { baseUrl } = srv;

  // 1. Старт входа: редирект в Discord, state в БД и cookie.
  const start = await beginOAuth(baseUrl);
  assert.equal(start.location.origin, 'https://discord.com');
  assert.equal(start.location.pathname, '/oauth2/authorize');
  assert.equal(start.location.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(start.location.searchParams.get('redirect_uri'), 'http://localhost:4100/api/auth/discord/callback');
  assert.equal(start.location.searchParams.get('response_type'), 'code');
  assert.equal(start.location.searchParams.get('scope'), 'identify');
  assert.equal(start.location.searchParams.get('state'), start.state);
  assert.ok(start.state.length >= 40);
  assert.match(start.setCookie, /dlc_oauth_state=/);
  assert.match(start.setCookie, /HttpOnly/i);
  assert.match(start.setCookie, /SameSite=Lax/i);
  assert.match(start.setCookie, /Path=\/api\/auth\/discord/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_states').get().n, 1);
  assert.equal(ctx.db.prepare('SELECT state_hash FROM oauth_states').get().state_hash, hashToken(start.state));

  // Без cookie state не принимается и не тратится.
  const noCookie = await oauthCallback(baseUrl, { state: start.state, cookie: null });
  assert.equal(noCookie.status, 302);
  assert.equal(noCookie.headers.get('location'), 'http://localhost:5173/#auth?error=invalid_state');
  assert.equal(mock.calls.length, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_states').get().n, 1);

  // Неверный state с чужой cookie тоже отклоняется.
  const wrongState = await oauthCallback(baseUrl, { state: 'x'.repeat(start.state.length), cookie: start.cookie });
  assert.equal(wrongState.headers.get('location'), 'http://localhost:5173/#auth?error=invalid_state');
  assert.equal(mock.calls.length, 0);

  // 2. Успешный callback.
  const callback = await oauthCallback(baseUrl, { state: start.state, cookie: start.cookie });
  assert.equal(callback.status, 302);
  const callbackLocation = callback.headers.get('location');
  const ticket = extractTicket(callbackLocation);
  assert.match(ticket, /^[A-Za-z0-9_-]{20,}$/);
  const clearCookie = callback.headers.get('set-cookie') || '';
  assert.match(clearCookie, /dlc_oauth_state=;/);
  assert.match(clearCookie, /Expires=Thu, 01 Jan 1970/);

  assert.equal(mock.calls.length, 2);
  const tokenCall = mock.calls[0];
  assert.equal(tokenCall.url, DISCORD_OAUTH_TOKEN_URL);
  assert.equal(tokenCall.options.method, 'POST');
  assert.match(tokenCall.options.headers['Content-Type'], /application\/x-www-form-urlencoded/);
  const tokenBody = new URLSearchParams(tokenCall.options.body);
  assert.equal(tokenBody.get('client_id'), CLIENT_ID);
  assert.equal(tokenBody.get('client_secret'), 'discord-client-secret-for-tests');
  assert.equal(tokenBody.get('grant_type'), 'authorization_code');
  assert.equal(tokenBody.get('code'), 'oauth-code-123');
  assert.equal(tokenBody.get('redirect_uri'), 'http://localhost:4100/api/auth/discord/callback');
  const profileCall = mock.calls[1];
  assert.equal(profileCall.url, DISCORD_CURRENT_USER_URL);
  assert.equal(profileCall.options.headers.Authorization, 'Bearer discord-access-token');

  // Пользователь зарегистрирован, state потрачен, ticket хранится только как хэш.
  const registered = ctx.store.getUser(USER_ID);
  assert.equal(registered.username, 'neo');
  assert.equal(registered.globalName, 'Neo');
  assert.equal(registered.avatar, 'hash-avatar');
  assert.equal(registered.registered, true);
  assert.equal(registered.registeredAt, ctx.clock.now);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_states').get().n, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM login_tickets').get().n, 1);
  assert.equal(ctx.db.prepare('SELECT ticket_hash FROM login_tickets').get().ticket_hash, hashToken(ticket));

  // Повтор callback с тем же state отклоняется и не создаёт новый ticket.
  const replay = await oauthCallback(baseUrl, { state: start.state, cookie: start.cookie });
  assert.equal(replay.headers.get('location'), 'http://localhost:5173/#auth?error=invalid_state');
  assert.equal(mock.calls.length, 2);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM login_tickets').get().n, 1);

  // 3. Обмен ticket на bearer-токен.
  const exchange = await fetch(`${baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: FRONTEND_ORIGIN },
    body: JSON.stringify({ ticket }),
  });
  assert.equal(exchange.status, 200);
  assert.equal(exchange.headers.get('access-control-allow-origin'), FRONTEND_ORIGIN);
  const session = await exchange.json();
  assert.match(session.token, /^[A-Za-z0-9_-]{40,}$/);
  assert.equal(session.expiresAt, ctx.clock.now + SITE_SESSION_TTL_MS);
  assert.deepEqual(session.user, {
    id: USER_ID,
    username: 'neo',
    displayName: 'Neo',
    avatarUrl: `https://cdn.discordapp.com/avatars/${USER_ID}/hash-avatar.png?size=128`,
    balance: 0,
    registered: true,
  });
  assert.equal(ctx.store.getWebSession(hashToken(session.token)).userId, USER_ID);
  assert.notEqual(ctx.db.prepare('SELECT token_hash FROM web_sessions').get().token_hash, session.token);

  const exchangeReplay = await fetch(`${baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket }),
  });
  assert.equal(exchangeReplay.status, 401);
  assert.deepEqual(await exchangeReplay.json(), { error: 'invalid_ticket' });

  const auth = { Authorization: `Bearer ${session.token}` };

  // 4. /api/me до пополнения.
  const meBefore = await fetch(`${baseUrl}/api/me`, { headers: { ...auth, Origin: FRONTEND_ORIGIN } });
  assert.equal(meBefore.status, 200);
  assert.equal(meBefore.headers.get('access-control-allow-origin'), FRONTEND_ORIGIN);
  assert.equal(meBefore.headers.get('cache-control'), 'no-store');
  const before = await meBefore.json();
  assert.equal(before.user.id, USER_ID);
  assert.equal(before.user.balance, 0);
  assert.deepEqual(before.access, {
    enabled: true,
    banned: false,
    ban: null,
    siteAuthConfigured: true,
  });
  assert.equal(before.siteCode, null);
  assert.deepEqual(before.transactions, []);
  assert.deepEqual(before.limits, { maxTopup: 1_000_000_000, codeTtlSeconds: 600 });

  // 5. /admindlc11: код появляется в /api/me, попытка уменьшает счётчик.
  const siteSession = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  const meCode = await (await fetch(`${baseUrl}/api/me`, { headers: auth })).json();
  assert.deepEqual(meCode.siteCode, {
    code: siteSession.code,
    createdAt: ctx.clock.now,
    expiresAt: ctx.clock.now + 600_000,
    ttlSeconds: 600,
    attemptsLeft: 5,
  });

  assert.equal(
    ctx.dlc.verifyCode({ sessionId: siteSession.session.id, userId: USER_ID, rawCode: 'Wrong123' }).reason,
    'wrong_code',
  );
  const meAfterWrong = await (await fetch(`${baseUrl}/api/me`, { headers: auth })).json();
  assert.equal(meAfterWrong.siteCode.attemptsLeft, 4);

  const verified = ctx.dlc.verifyCode({ sessionId: siteSession.session.id, userId: USER_ID, rawCode: siteSession.code });
  assert.equal(verified.ok, true);
  const topup = ctx.dlc.applyTopup({ sessionId: siteSession.session.id, userId: USER_ID, rawAmount: '250' });
  assert.equal(topup.ok, true);

  const afterTopup = await (await fetch(`${baseUrl}/api/me`, { headers: auth })).json();
  assert.equal(afterTopup.user.balance, 250);
  assert.equal(afterTopup.siteCode, null, 'после подтверждения код с сайта исчезает');
  assert.equal(afterTopup.transactions.length, 1);
  assert.deepEqual(
    { ...afterTopup.transactions[0], id: undefined },
    { id: undefined, type: 'topup', amount: 250, balanceAfter: 250, createdAt: ctx.clock.now },
  );
  assert.equal(typeof afterTopup.transactions[0].id, 'number');

  // 6. Глобальное выключение и бан отражаются в кабинете.
  ctx.store.setEnabled(false, OWNER_ID);
  ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  const meDisabled = await (await fetch(`${baseUrl}/api/me`, { headers: auth })).json();
  assert.equal(meDisabled.access.enabled, false);
  assert.equal(meDisabled.siteCode, null);

  ctx.store.setEnabled(true, OWNER_ID);
  ctx.clock.advance(1000);
  const hidden = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  ctx.store.banUser(USER_ID, OWNER_ID, 'причина бана');
  const meBanned = await (await fetch(`${baseUrl}/api/me`, { headers: auth })).json();
  assert.equal(meBanned.access.banned, true);
  assert.deepEqual(meBanned.access.ban, { reason: 'причина бана', createdAt: ctx.clock.now });
  assert.equal(meBanned.siteCode, null);
  assert.notEqual(hidden.code, undefined);

  // 7. Выход удаляет веб-сессию.
  const logout = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: auth });
  assert.equal(logout.status, 204);
  const meAfterLogout = await fetch(`${baseUrl}/api/me`, { headers: auth });
  assert.equal(meAfterLogout.status, 401);
  assert.deepEqual(await meAfterLogout.json(), { error: 'unauthorized' });
});

test('OAuth: ошибки обмена кода и профиля возвращают понятный код ошибки', async (t) => {
  let mode = 'token-fail';
  const mock = createMockDiscord();
  const flakyClient = (url, options) => {
    mock.calls.push({ url, options });
    if (mode === 'throw') throw new Error('network down');
    if (url === DISCORD_OAUTH_TOKEN_URL) {
      if (mode === 'token-fail') return Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }));
      if (mode === 'no-token') return Promise.resolve(Response.json({ token_type: 'Bearer' }));
      return Promise.resolve(Response.json({ access_token: 'discord-access-token' }));
    }
    if (url === DISCORD_CURRENT_USER_URL) {
      if (mode === 'profile-fail') return Promise.resolve(Response.json({ message: 'error' }, { status: 500 }));
      if (mode === 'bad-profile') return Promise.resolve(Response.json({ id: 'not-a-snowflake', username: 'neo' }));
      return Promise.resolve(
        Response.json({ id: USER_ID, username: 'neo', global_name: 'Neo', avatar: 'hash-avatar' }),
      );
    }
    return Promise.reject(new Error(`Неожиданный URL: ${url}`));
  };

  const ctx = createTestContext();
  const srv = await startServer({ ctx, httpClient: (url, options) => flakyClient(url, options) });
  t.after(() => srv.close());

  const cases = [
    ['token-fail', 'oauth_failed'],
    ['no-token', 'oauth_failed'],
    ['profile-fail', 'profile_failed'],
    ['bad-profile', 'profile_failed'],
    ['throw', 'discord_unavailable'],
  ];

  for (const [scenario, expectedError] of cases) {
    mode = scenario;
    const start = await beginOAuth(srv.baseUrl);
    const callback = await oauthCallback(srv.baseUrl, { state: start.state, cookie: start.cookie });
    assert.equal(callback.status, 302, scenario);
    assert.equal(callback.headers.get('location'), `http://localhost:5173/#auth?error=${expectedError}`, scenario);
  }

  assert.equal(ctx.store.getUser(USER_ID), null, 'при ошибках пользователь не регистрируется');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM login_tickets').get().n, 0);
});

test('OAuth: access_denied, пустой callback и непостроенный OAuth', async (t) => {
  const ctx = createTestContext();
  const srv = await startServer({ ctx });
  t.after(() => srv.close());

  const denied = await fetch(`${srv.baseUrl}/api/auth/discord/callback?error=access_denied`, { redirect: 'manual' });
  assert.equal(denied.status, 302);
  assert.equal(denied.headers.get('location'), 'http://localhost:5173/#auth?error=access_denied');

  const empty = await fetch(`${srv.baseUrl}/api/auth/discord/callback`, { redirect: 'manual' });
  assert.equal(empty.status, 302);
  assert.equal(empty.headers.get('location'), 'http://localhost:5173/#auth?error=invalid_request');

  const missingState = await fetch(`${srv.baseUrl}/api/auth/discord/callback?code=abc`, { redirect: 'manual' });
  assert.equal(missingState.headers.get('location'), 'http://localhost:5173/#auth?error=invalid_request');

  const noOauthCtx = createTestContext();
  const noOauth = await startServer({
    ctx: noOauthCtx,
    env: { DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '' },
  });
  t.after(() => noOauth.close());

  const status = await (await fetch(`${noOauth.baseUrl}/api/public/status`)).json();
  assert.equal(status.siteAuthConfigured, false);
  assert.equal(status.bot.online, false);
  assert.equal(status.bot.inviteUrl, null);
  assert.equal(status.bot.userInstallUrl, null);

  const start = await fetch(`${noOauth.baseUrl}/api/auth/discord`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  assert.equal(start.headers.get('location'), 'http://localhost:5173/#auth?error=not_configured');
  assert.equal(noOauthCtx.db.prepare('SELECT COUNT(*) AS n FROM oauth_states').get().n, 0);
});

test('вход по тикету без OAuth: тикет одноразовый и истекает', async (t) => {
  const ctx = createTestContext();
  const srv = await startServer({ ctx });
  t.after(() => srv.close());

  ctx.store.upsertProfile({ id: USER_ID, username: 'tester', globalName: null, avatar: null }, { register: true });
  ctx.store.createLoginTicket(hashToken('valid-ticket-value-0123456789'), USER_ID, LOGIN_TICKET_TTL_MS);

  const ok = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: '  valid-ticket-value-0123456789  ' }),
  });
  assert.equal(ok.status, 200);
  const payload = await ok.json();
  assert.equal(payload.user.username, 'tester');
  assert.equal(payload.user.displayName, 'tester');
  assert.equal(payload.user.avatarUrl, `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(USER_ID) >> 22n) % 6n)}.png`);

  const replay = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: 'valid-ticket-value-0123456789' }),
  });
  assert.equal(replay.status, 401);

  ctx.store.createLoginTicket(hashToken('expired-ticket-value-0123456789'), USER_ID, LOGIN_TICKET_TTL_MS);
  ctx.clock.advance(LOGIN_TICKET_TTL_MS);
  const expired = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: 'expired-ticket-value-0123456789' }),
  });
  assert.equal(expired.status, 401);
  assert.deepEqual(await expired.json(), { error: 'invalid_ticket' });
});
