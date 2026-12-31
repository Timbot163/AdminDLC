import 'dotenv/config';

import { REST } from 'discord.js';

import { registerCommands } from '../src/bot/commands.js';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';

const config = loadConfig(process.env);
const logger = createLogger(config.logLevel, 'register');

if (!config.discordToken || !config.clientId) {
  logger.error('Нужны DISCORD_TOKEN и DISCORD_CLIENT_ID в .env');
  process.exit(1);
}

const rest = new REST({ version: '10' }).setToken(config.discordToken);

try {
  await registerCommands(rest, config.clientId, config.devGuildId, logger);
  if (config.devGuildId) {
    logger.info('Команды зарегистрированы только в тестовом сервере (DISCORD_DEV_GUILD_ID).');
  } else {
    logger.info('Команды зарегистрированы глобально. Discord может обновить их в течение нескольких минут.');
  }
} catch (error) {
  logger.error('Не удалось зарегистрировать команды', {
    error: error?.message,
    status: error?.status ?? null,
  });
  process.exit(1);
}
