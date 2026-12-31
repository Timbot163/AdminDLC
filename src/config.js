import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_CODE_TTL_SECONDS,
  DEFAULT_MAX_CODE_ATTEMPTS,
  DEFAULT_MAX_TOPUP,
} from './constants.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseInteger(value, fallback, { min, max }) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Некорректное числовое значение: "${value}" (ожидается от ${min} до ${max})`);
  }
  return parsed;
}

/** Убирает завершающие слэши, сохраняя путь (нужен для GitHub Pages). */
export function normalizeBaseUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Некорректный URL: "${raw}"`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`URL должен начинаться с http:// или https://: "${raw}"`);
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

export function loadConfig(env = process.env) {
  const nodeEnv = (env.NODE_ENV || 'development').trim();
  const production = nodeEnv === 'production';
  // На некоторых хостингах (например, Bot-Hosting.net) порт приходит в SERVER_PORT.
  const port = parseInteger(
    (env.SERVER_PORT || '').trim() || env.PORT,
    3000,
    { min: 1, max: 65535 },
  );
  const host = (env.HOST || '0.0.0.0').trim();

  let sessionSecret = (env.SESSION_SECRET || '').trim();
  let generatedSecret = false;
  if (!sessionSecret) {
    if (production) {
      throw new Error('SESSION_SECRET обязателен в production (минимум 32 символа).');
    }
    sessionSecret = crypto.randomBytes(48).toString('base64url');
    generatedSecret = true;
  }
  if (sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET должен содержать минимум 32 символа.');
  }

  const publicUrl = normalizeBaseUrl(env.PUBLIC_URL || `http://localhost:${port}`);
  const frontendUrl = normalizeBaseUrl(env.FRONTEND_URL || publicUrl);
  const extraAllowedOrigins = String(env.EXTRA_ALLOWED_ORIGINS || '')
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => new URL(normalizeBaseUrl(value)).origin);

  const discordToken = (env.DISCORD_TOKEN || '').trim();
  const clientId = (env.DISCORD_CLIENT_ID || '').trim();
  const clientSecret = (env.DISCORD_CLIENT_SECRET || '').trim();
  const devGuildId = (env.DISCORD_DEV_GUILD_ID || '').trim();

  if (clientId && !/^\d{17,20}$/.test(clientId)) {
    throw new Error('DISCORD_CLIENT_ID должен быть числовым ID приложения Discord.');
  }
  if (devGuildId && !/^\d{17,20}$/.test(devGuildId)) {
    throw new Error('DISCORD_DEV_GUILD_ID должен быть числовым ID сервера Discord.');
  }

  const databasePathRaw = (env.DATABASE_PATH || '').trim();
  const databasePath = databasePathRaw
    ? path.resolve(ROOT_DIR, databasePathRaw)
    : path.join(ROOT_DIR, 'data', 'admindlc.sqlite');

  const codeTtlSeconds = parseInteger(env.ADMIN_DLC_CODE_TTL_SECONDS, DEFAULT_CODE_TTL_SECONDS, {
    min: 60,
    max: 3600,
  });
  const maxCodeAttempts = parseInteger(env.ADMIN_DLC_MAX_ATTEMPTS, DEFAULT_MAX_CODE_ATTEMPTS, {
    min: 1,
    max: 20,
  });
  const maxTopup = parseInteger(env.ADMIN_DLC_MAX_TOPUP, DEFAULT_MAX_TOPUP, {
    min: 1,
    max: DEFAULT_MAX_TOPUP,
  });

  const trustProxyRaw = (env.TRUST_PROXY || '').trim().toLowerCase();
  const trustProxy = trustProxyRaw === '1' || trustProxyRaw === 'true' || trustProxyRaw === 'yes';

  const siteDir = path.join(ROOT_DIR, 'site');
  const oauthConfigured = Boolean(clientId && clientSecret);

  return Object.freeze({
    nodeEnv,
    production,
    isTest: nodeEnv === 'test',
    port,
    host,
    rootDir: ROOT_DIR,
    siteDir,
    databasePath,
    sessionSecret,
    generatedSecret,
    discordToken,
    clientId,
    clientSecret,
    devGuildId,
    botConfigured: Boolean(discordToken && clientId),
    oauthConfigured,
    publicUrl,
    frontendUrl,
    publicOrigin: new URL(publicUrl).origin,
    frontendOrigin: new URL(frontendUrl).origin,
    allowedOrigins: new Set([
      new URL(publicUrl).origin,
      new URL(frontendUrl).origin,
      ...extraAllowedOrigins,
    ]),
    oauthRedirectUri: `${publicUrl}/api/auth/discord/callback`,
    trustProxy,
    codeTtlSeconds,
    maxCodeAttempts,
    maxTopup,
    logLevel: (env.LOG_LEVEL || (nodeEnv === 'test' ? 'silent' : 'info')).trim(),
  });
}
