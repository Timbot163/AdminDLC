import 'dotenv/config';

import { loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { createLogger } from '../logger.js';
import { createCodeCrypto } from '../security.js';
import { createDlcService } from '../services/dlc-service.js';
import { createStore } from '../store.js';
import { createWebApp } from './app.js';

/**
 * Запуск только сайта и API, без подключения к Discord.
 * Удобно для локальной разработки интерфейса и проверки API.
 */
const config = loadConfig(process.env);
const logger = createLogger(config.logLevel, 'web-standalone');

if (!config.botConfigured) {
  logger.warn('Режим только сайта: Discord-бот не запущен, команды не обрабатываются.');
}
if (!config.oauthConfigured) {
  logger.warn('Вход через Discord не настроен: задайте DISCORD_CLIENT_ID и DISCORD_CLIENT_SECRET.');
}

const db = openDatabase(config.databasePath);
const store = createStore(db);
const dlc = createDlcService({
  store,
  codeCrypto: createCodeCrypto(config.sessionSecret),
  codeTtlSeconds: config.codeTtlSeconds,
  maxCodeAttempts: config.maxCodeAttempts,
  maxTopup: config.maxTopup,
  logger,
});

const app = createWebApp({ config, store, dlc, logger, getBotInfo: () => null });
const server = app.listen(config.port, config.host, () => {
  logger.info(`Сайт и API запущены: ${config.publicUrl} (${config.host}:${config.port})`);
});

const cleanupTimer = setInterval(() => store.purgeExpired(), 10 * 60 * 1000);
cleanupTimer.unref?.();

function shutdown() {
  clearInterval(cleanupTimer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
