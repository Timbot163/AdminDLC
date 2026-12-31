import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { loadConfig, normalizeBaseUrl } from '../src/config.js';
import { TEST_SECRET } from './helpers.js';

const PROD_ENV = Object.freeze({
  NODE_ENV: 'production',
  PORT: '8080',
  HOST: '127.0.0.1',
  SESSION_SECRET: TEST_SECRET,
  PUBLIC_URL: 'https://admin-dlc.example.com/',
  FRONTEND_URL: 'https://timbot163.github.io/AdminDLC/',
  DISCORD_TOKEN: 'discord-token-for-tests',
  DISCORD_CLIENT_ID: '123456789012345678',
  DISCORD_CLIENT_SECRET: 'discord-client-secret',
  DATABASE_PATH: 'data/test.sqlite',
});

test('normalizeBaseUrl убирает завершающие слэши и сохраняет путь', () => {
  assert.equal(normalizeBaseUrl('https://example.com/'), 'https://example.com');
  assert.equal(normalizeBaseUrl('https://example.com///'), 'https://example.com');
  assert.equal(normalizeBaseUrl('https://timbot163.github.io/AdminDLC/'), 'https://timbot163.github.io/AdminDLC');
  assert.equal(normalizeBaseUrl('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeBaseUrl(''), '');
  assert.throws(() => normalizeBaseUrl('example.com'), /Некорректный URL/);
  assert.throws(() => normalizeBaseUrl('ftp://example.com'), /http/);
});

test('production: полная конфигурация с GitHub Pages во FRONTEND_URL', () => {
  const config = loadConfig(PROD_ENV);

  assert.equal(config.production, true);
  assert.equal(config.isTest, false);
  assert.equal(config.port, 8080);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.generatedSecret, false);
  assert.equal(config.sessionSecret, TEST_SECRET);
  assert.equal(config.publicUrl, 'https://admin-dlc.example.com');
  assert.equal(config.frontendUrl, 'https://timbot163.github.io/AdminDLC');
  assert.equal(config.publicOrigin, 'https://admin-dlc.example.com');
  assert.equal(config.frontendOrigin, 'https://timbot163.github.io');
  assert.ok(config.allowedOrigins.has('https://admin-dlc.example.com'));
  assert.ok(config.allowedOrigins.has('https://timbot163.github.io'));
  assert.equal(config.allowedOrigins.size, 2);
  assert.equal(config.oauthRedirectUri, 'https://admin-dlc.example.com/api/auth/discord/callback');
  assert.equal(config.oauthConfigured, true);
  assert.equal(config.botConfigured, true);
  assert.equal(config.devGuildId, '');
  assert.equal(config.databasePath, path.resolve(config.rootDir, 'data/test.sqlite'));
  assert.equal(config.codeTtlSeconds, 600);
  assert.equal(config.maxCodeAttempts, 5);
  assert.equal(config.maxTopup, 1_000_000_000);
  assert.equal(config.trustProxy, false);
  assert.equal(config.siteDir, path.join(config.rootDir, 'site'));

  const hosted = loadConfig({ ...PROD_ENV, SERVER_PORT: '41234' });
  assert.equal(hosted.port, 41234, 'SERVER_PORT (Bot-Hosting.net и др.) важнее PORT');
});

test('EXTRA_ALLOWED_ORIGINS добавляет originы CORS для дополнительных фронтендов', () => {
  const config = loadConfig({
    ...PROD_ENV,
    FRONTEND_URL: PROD_ENV.PUBLIC_URL,
    EXTRA_ALLOWED_ORIGINS: 'https://timbot163.github.io, https://example.org/any/path',
  });

  assert.equal(config.frontendUrl, 'https://admin-dlc.example.com');
  assert.equal(config.allowedOrigins.size, 3);
  assert.ok(config.allowedOrigins.has('https://admin-dlc.example.com'));
  assert.ok(config.allowedOrigins.has('https://timbot163.github.io'));
  assert.ok(config.allowedOrigins.has('https://example.org'));
});

test('development: без SESSION_SECRET генерируется временный ключ', () => {
  const config = loadConfig({});
  assert.equal(config.nodeEnv, 'development');
  assert.equal(config.production, false);
  assert.equal(config.generatedSecret, true);
  assert.ok(config.sessionSecret.length >= 32);
  assert.equal(config.port, 3000);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.publicUrl, 'http://localhost:3000');
  assert.equal(config.frontendUrl, 'http://localhost:3000');
  assert.equal(config.databasePath, path.join(config.rootDir, 'data', 'admindlc.sqlite'));
  assert.equal(config.oauthConfigured, false);
  assert.equal(config.botConfigured, false);
  assert.notEqual(loadConfig({}).sessionSecret, config.sessionSecret, 'ключ каждый раз новый');
});

test('production требует SESSION_SECRET длиной минимум 32 символа', () => {
  assert.throws(() => loadConfig({ ...PROD_ENV, SESSION_SECRET: '' }), /SESSION_SECRET/);
  assert.throws(() => loadConfig({ ...PROD_ENV, SESSION_SECRET: 'short-secret' }), /SESSION_SECRET/);
  assert.throws(() => loadConfig({ ...PROD_ENV, SESSION_SECRET: 'x'.repeat(31) }), /SESSION_SECRET/);
  assert.doesNotThrow(() => loadConfig({ ...PROD_ENV, SESSION_SECRET: 'x'.repeat(32) }));
});

test('валидация числовых и строковых параметров', () => {
  assert.throws(() => loadConfig({ ...PROD_ENV, PORT: '0' }), /Некорректное числовое значение/);
  assert.throws(() => loadConfig({ ...PROD_ENV, PORT: '70000' }), /Некорректное числовое значение/);
  assert.throws(() => loadConfig({ ...PROD_ENV, PORT: 'abc' }), /Некорректное числовое значение/);
  assert.throws(() => loadConfig({ ...PROD_ENV, ADMIN_DLC_CODE_TTL_SECONDS: '10' }), /Некорректное/);
  assert.throws(() => loadConfig({ ...PROD_ENV, ADMIN_DLC_CODE_TTL_SECONDS: '99999' }), /Некорректное/);
  assert.throws(() => loadConfig({ ...PROD_ENV, ADMIN_DLC_MAX_ATTEMPTS: '0' }), /Некорректное/);
  assert.throws(() => loadConfig({ ...PROD_ENV, ADMIN_DLC_MAX_TOPUP: '0' }), /Некорректное/);
  assert.throws(() => loadConfig({ ...PROD_ENV, DISCORD_CLIENT_ID: 'not-a-snowflake' }), /DISCORD_CLIENT_ID/);
  assert.throws(() => loadConfig({ ...PROD_ENV, DISCORD_DEV_GUILD_ID: '123' }), /DISCORD_DEV_GUILD_ID/);
  assert.throws(() => loadConfig({ ...PROD_ENV, PUBLIC_URL: 'not-a-url' }), /Некорректный URL/);
  assert.throws(() => loadConfig({ ...PROD_ENV, FRONTEND_URL: 'ftp://example.com' }), /http/);
});

test('необязательные параметры читаются и нормализуются', () => {
  const config = loadConfig({
    ...PROD_ENV,
    DISCORD_DEV_GUILD_ID: '987654321098765432',
    DISCORD_TOKEN: '',
    ADMIN_DLC_CODE_TTL_SECONDS: '120',
    ADMIN_DLC_MAX_ATTEMPTS: '3',
    ADMIN_DLC_MAX_TOPUP: '5000',
    TRUST_PROXY: 'TRUE',
    LOG_LEVEL: 'debug',
    FRONTEND_URL: '',
  });

  assert.equal(config.devGuildId, '987654321098765432');
  assert.equal(config.botConfigured, false, 'без DISCORD_TOKEN бот не настроен');
  assert.equal(config.oauthConfigured, true, 'OAuth работает и без токена бота');
  assert.equal(config.codeTtlSeconds, 120);
  assert.equal(config.maxCodeAttempts, 3);
  assert.equal(config.maxTopup, 5000);
  assert.equal(config.trustProxy, true);
  assert.equal(config.logLevel, 'debug');
  assert.equal(config.frontendUrl, config.publicUrl, 'пустой FRONTEND_URL = PUBLIC_URL');
});

test('режим test отключает шум логов и помечается флагом isTest', () => {
  const config = loadConfig({ NODE_ENV: 'test' });
  assert.equal(config.isTest, true);
  assert.equal(config.logLevel, 'silent');
  assert.equal(config.production, false);
});
