import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';

import {
  DISCORD_CURRENT_USER_URL,
  DISCORD_INSTALL_USER_URL,
  DISCORD_INVITE_GUILD_URL,
  DISCORD_OAUTH_AUTHORIZE_URL,
  DISCORD_OAUTH_TOKEN_URL,
  LOGIN_TICKET_TTL_MS,
  OAUTH_STATE_TTL_MS,
  SITE_SESSION_TTL_MS,
  USER_ID_PATTERN,
} from '../constants.js';
import {
  generateToken,
  hashToken,
  normalizeCode,
  timingSafeEqualStrings,
} from '../security.js';

const DISCORD_CDN = 'https://cdn.discordapp.com';

function parseCookies(header) {
  const result = {};
  if (!header || typeof header !== 'string') return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = value;
    }
  }
  return result;
}

function defaultAvatarIndex(userId) {
  try {
    return Number((BigInt(userId) >> 22n) % 6n);
  } catch {
    return 0;
  }
}

function avatarUrl(user) {
  if (user.avatar) {
    return `${DISCORD_CDN}/avatars/${user.id}/${user.avatar}.png?size=128`;
  }
  return `${DISCORD_CDN}/embed/avatars/${defaultAvatarIndex(user.id)}.png`;
}

function serializeUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.globalName || user.username || 'Пользователь Discord',
    avatarUrl: avatarUrl(user),
    balance: user.balance,
    registered: user.registered,
  };
}

function safeString(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : null;
}

/**
 * HTTP-приложение: статический сайт + API для входа через Discord,
 * личного кабинета и выдачи кода для /admindlc11.
 */
export function createWebApp({
  config,
  store,
  dlc,
  logger,
  getBotInfo = () => null,
  httpClient = globalThis.fetch,
  enableRateLimit = !config.isTest,
}) {
  const app = express();
  const log = logger.child('web');
  const indexPath = path.join(config.siteDir, 'index.html');
  const notFoundPath = path.join(config.siteDir, '404.html');
  const secureCookies = config.publicUrl.startsWith('https://');

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy ? 1 : false);

  // Страница 404 одностраничная: её единственный <style> разрешаем по SHA-256-хэшу.
  let notFoundStyleHash = null;
  if (fs.existsSync(notFoundPath)) {
    const notFoundHtml = fs.readFileSync(notFoundPath, 'utf8');
    const styleMatch = /<style>([\s\S]*?)<\/style>/.exec(notFoundHtml);
    if (styleMatch) {
      notFoundStyleHash = `'sha256-${crypto.createHash('sha256').update(styleMatch[1]).digest('base64')}'`;
    }
  }

  const cspDirectives = {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'", 'https://fonts.googleapis.com', ...(notFoundStyleHash ? [notFoundStyleHash] : [])],
    fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
    imgSrc: ["'self'", 'data:', DISCORD_CDN],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
  };
  if (!config.production) cspDirectives.upgradeInsecureRequests = null;

  app.use(
    helmet({
      contentSecurityPolicy: { directives: cspDirectives },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );

  // --- CORS и общие заголовки API ---
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (origin) {
      if (!config.allowedOrigins.has(origin)) {
        if (req.method === 'OPTIONS') return res.status(403).end();
        return res.status(403).json({ error: 'origin_not_allowed' });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  });

  app.use('/api', express.json({ limit: '10kb', strict: true }));

  // --- Ограничение частоты запросов для входа ---
  const authLimiter = enableRateLimit
    ? rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 60,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        handler: (_req, res) =>
          res.status(429).json({
            error: 'rate_limited',
            message: 'Слишком много попыток входа. Попробуйте позже.',
          }),
      })
    : (_req, _res, next) => next();

  function oauthCookieOptions() {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookies,
      path: '/api/auth/discord',
      maxAge: OAUTH_STATE_TTL_MS,
    };
  }

  function clearOAuthCookie(res) {
    res.clearCookie('dlc_oauth_state', {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookies,
      path: '/api/auth/discord',
    });
  }

  function redirectAuthError(res, code) {
    return res.redirect(302, `${config.frontendUrl}/#auth?error=${encodeURIComponent(code)}`);
  }

  function requireAuth(req, res, next) {
    const header = req.get('authorization') || '';
    const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(header);
    if (!match) return res.status(401).json({ error: 'unauthorized' });

    const tokenHash = hashToken(match[1]);
    const session = store.getWebSession(tokenHash);
    if (!session) return res.status(401).json({ error: 'unauthorized' });

    const user = store.getUser(session.userId);
    if (!user) {
      store.deleteWebSession(tokenHash);
      return res.status(401).json({ error: 'unauthorized' });
    }

    req.auth = { tokenHash, session, user };
    return next();
  }

  function buildMeResponse(userId) {
    const user = store.getUser(userId);
    if (!user) return null;
    const ban = store.getBan(userId);
    const enabled = store.isEnabled();
    const siteCode = dlc.getActiveSiteCode(userId);
    const transactions = store.listTransactions(userId, 10).map((item) => ({
      id: item.id,
      type: item.type,
      amount: item.amount,
      balanceAfter: item.balanceAfter,
      createdAt: item.createdAt,
    }));

    return {
      user: serializeUser(user),
      access: {
        enabled,
        banned: Boolean(ban),
        ban: ban ? { reason: ban.reason, createdAt: ban.createdAt } : null,
        siteAuthConfigured: config.oauthConfigured,
      },
      siteCode: siteCode
        ? {
            code: siteCode.code,
            createdAt: siteCode.createdAt,
            expiresAt: siteCode.expiresAt,
            ttlSeconds: siteCode.ttlSeconds,
            attemptsLeft: siteCode.attemptsLeft,
          }
        : null,
      transactions,
      limits: {
        maxTopup: config.maxTopup,
        codeTtlSeconds: config.codeTtlSeconds,
      },
    };
  }

  // --- Служебные ---
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get('/api/public/status', (_req, res) => {
    const botInfo = getBotInfo();
    res.json({
      enabled: store.isEnabled(),
      siteAuthConfigured: config.oauthConfigured,
      codeTtlSeconds: config.codeTtlSeconds,
      maxTopup: config.maxTopup,
      bot: {
        online: Boolean(botInfo),
        username: botInfo?.username ?? null,
        avatarUrl: botInfo?.avatarUrl ?? null,
        inviteUrl: config.clientId ? DISCORD_INVITE_GUILD_URL(config.clientId) : null,
        userInstallUrl: config.clientId ? DISCORD_INSTALL_USER_URL(config.clientId) : null,
      },
    });
  });

  // --- Вход через Discord (OAuth2 Authorization Code + state + одноразовый ticket) ---
  app.get('/api/auth/discord', authLimiter, (_req, res) => {
    if (!config.oauthConfigured) {
      return redirectAuthError(res, 'not_configured');
    }

    const state = generateToken(32);
    store.createOAuthState(hashToken(state), OAUTH_STATE_TTL_MS);
    res.cookie('dlc_oauth_state', state, oauthCookieOptions());

    const authorizeUrl = new URL(DISCORD_OAUTH_AUTHORIZE_URL);
    authorizeUrl.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.oauthRedirectUri,
      response_type: 'code',
      scope: 'identify',
      state,
    }).toString();
    return res.redirect(302, authorizeUrl.toString());
  });

  app.get('/api/auth/discord/callback', authLimiter, async (req, res) => {
    clearOAuthCookie(res);

    const { code, state, error } = req.query;
    if (error) return redirectAuthError(res, 'access_denied');
    if (typeof code !== 'string' || typeof state !== 'string' || !code || !state) {
      return redirectAuthError(res, 'invalid_request');
    }

    const cookies = parseCookies(req.headers.cookie);
    const cookieState = cookies.dlc_oauth_state;
    const stateMatches =
      typeof cookieState === 'string' &&
      state.length <= 256 &&
      cookieState.length <= 256 &&
      timingSafeEqualStrings(cookieState, state);

    if (!stateMatches || !store.consumeOAuthState(hashToken(state))) {
      return redirectAuthError(res, 'invalid_state');
    }

    try {
      const tokenResponse = await httpClient(DISCORD_OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: config.oauthRedirectUri,
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      });

      if (!tokenResponse.ok) {
        log.error('Discord отклонил обмен OAuth-кода', { status: tokenResponse.status });
        return redirectAuthError(res, 'oauth_failed');
      }

      const tokenData = await tokenResponse.json().catch(() => null);
      if (!tokenData?.access_token) {
        log.error('Discord вернул ответ без access_token');
        return redirectAuthError(res, 'oauth_failed');
      }

      const userResponse = await httpClient(DISCORD_CURRENT_USER_URL, {
        headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });

      if (!userResponse.ok) {
        log.error('Не удалось получить профиль Discord', { status: userResponse.status });
        return redirectAuthError(res, 'profile_failed');
      }

      const discordUser = await userResponse.json().catch(() => null);
      if (!discordUser?.id || !USER_ID_PATTERN.test(String(discordUser.id))) {
        log.error('Discord вернул некорректный профиль пользователя');
        return redirectAuthError(res, 'profile_failed');
      }

      store.upsertProfile(
        {
          id: discordUser.id,
          username: safeString(discordUser.username, 64),
          globalName: safeString(discordUser.global_name, 64),
          avatar: safeString(discordUser.avatar, 128),
        },
        { register: true },
      );

      const ticket = generateToken(24);
      store.createLoginTicket(hashToken(ticket), discordUser.id, LOGIN_TICKET_TTL_MS);
      log.info('Вход через Discord выполнен', { userId: discordUser.id });

      return res.redirect(
        302,
        `${config.frontendUrl}/#auth?ticket=${encodeURIComponent(ticket)}`,
      );
    } catch (exchangeError) {
      log.error('Ошибка входа через Discord', { error: exchangeError?.message });
      return redirectAuthError(res, 'discord_unavailable');
    }
  });

  app.post('/api/auth/exchange', authLimiter, (req, res) => {
    const ticket = normalizeCode(req.body?.ticket);
    if (ticket.length < 16 || ticket.length > 128) {
      return res.status(400).json({ error: 'invalid_request' });
    }

    const userId = store.consumeLoginTicket(hashToken(ticket));
    if (!userId) return res.status(401).json({ error: 'invalid_ticket' });

    const user = store.getUser(userId);
    if (!user) return res.status(401).json({ error: 'invalid_ticket' });

    const token = generateToken(32);
    const expiresAt = store.createWebSession(hashToken(token), userId, SITE_SESSION_TTL_MS);
    log.info('Создана веб-сессия', { userId });
    return res.json({ token, expiresAt, user: serializeUser(user) });
  });

  app.post('/api/auth/logout', requireAuth, (req, res) => {
    store.deleteWebSession(req.auth.tokenHash);
    return res.status(204).end();
  });

  app.get('/api/me', requireAuth, (req, res) => {
    const payload = buildMeResponse(req.auth.user.id);
    if (!payload) return res.status(401).json({ error: 'unauthorized' });
    return res.json(payload);
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  // --- Статический сайт ---
  app.use(
    express.static(config.siteDir, {
      index: 'index.html',
      maxAge: config.production ? '1h' : 0,
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html') || filePath.endsWith('config.js') || filePath.endsWith('404.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'not_found' });
    }
    if (fs.existsSync(notFoundPath)) return res.status(404).sendFile(notFoundPath);
    if (fs.existsSync(indexPath)) return res.status(404).sendFile(indexPath);
    return res.status(404).type('text/plain').send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json' });
    }
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'payload_too_large' });
    }
    log.error('Необработанная ошибка HTTP', {
      error: error?.stack || String(error),
      method: req.method,
      path: req.originalUrl,
    });
    if (req.originalUrl.startsWith('/api/')) {
      return res.status(500).json({ error: 'internal_error' });
    }
    return res.status(500).type('text/plain').send('Internal Server Error');
  });

  return app;
}
