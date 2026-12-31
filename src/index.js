import 'dotenv/config';

import { createBot } from './bot/index.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { createLogger } from './logger.js';
import { createCodeCrypto } from './security.js';
import { createDlcService } from './services/dlc-service.js';
import { createStore } from './store.js';
import { createWebApp } from './web/app.js';

async function main() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    console.error(`Ошибка конфигурации: ${error.message}`);
    process.exit(1);
  }

  const logger = createLogger(config.logLevel);
  if (!config.botConfigured) {
    logger.error('Не заданы DISCORD_TOKEN и/или DISCORD_CLIENT_ID. Заполните .env по примеру .env.example.');
    process.exit(1);
  }
  if (config.generatedSecret) {
    logger.warn('SESSION_SECRET не задан: используется временный ключ. Сессии и коды сайта сбросятся после перезапуска.');
  }
  if (!config.oauthConfigured) {
    logger.warn('DISCORD_CLIENT_SECRET не задан: вход на сайт и команда /admindlc11 недоступны, /admindlc продолжит работать.');
  }
  if (config.production && !config.publicUrl.startsWith('https://')) {
    logger.warn('PUBLIC_URL в production должен использовать HTTPS, иначе OAuth и cookie не будут работать корректно.');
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

  const bot = createBot({ config, store, dlc, logger: logger.child('discord') });

  try {
    await bot.start();
  } catch (error) {
    logger.error('Не удалось запустить Discord-бота. Проверьте DISCORD_TOKEN и доступ в интернет.', {
      error: error?.message,
    });
    db.close();
    process.exit(1);
  }

  const app = createWebApp({
    config,
    store,
    dlc,
    logger,
    getBotInfo: () => bot.getInfo(),
  });

  const server = app.listen(config.port, config.host, () => {
    logger.info(`Сайт и API запущены: ${config.publicUrl} (${config.host}:${config.port})`);
    logger.info(`OAuth redirect URI: ${config.oauthRedirectUri}`);
  });

  const cleanupTimer = setInterval(() => {
    try {
      store.purgeExpired();
    } catch (error) {
      logger.warn('Не удалось очистить истёкшие записи', { error: error?.message });
    }
  }, 10 * 60 * 1000);
  cleanupTimer.unref?.();

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Получен ${signal}, завершаем работу…`);
    clearInterval(cleanupTimer);

    const forceTimer = setTimeout(() => {
      logger.warn('Принудительное завершение по таймауту');
      process.exit(1);
    }, 8_000);
    forceTimer.unref?.();

    server.close(async () => {
      await bot.stop();
      try {
        db.close();
      } catch {
        // База уже закрыта — это нормально при повторном сигнале.
      }
      process.exit(0);
    });
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  console.error('Необработанный rejection:', reason);
});

main().catch((error) => {
  console.error('Критическая ошибка запуска:', error);
  process.exit(1);
});
