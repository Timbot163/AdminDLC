import { Routes } from 'discord.js';

/**
 * Описание slash-команд для Discord API.
 * integration_types: 0 — установка на сервер, 1 — установка пользователю.
 * contexts: 0 — сервер, 1 — личные сообщения с ботом, 2 — личные каналы.
 * Благодаря этому AdminDLC можно добавить как приложение и использовать
 * команды в панели приложений Discord.
 */
const INSTALLATION = Object.freeze({
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
});

export const COMMANDS = Object.freeze([
  {
    ...INSTALLATION,
    name: 'admindlc',
    description: 'Получить код в личные сообщения и пополнить кредиты',
  },
  {
    ...INSTALLATION,
    name: 'admindlc11',
    description: 'Получить код на сайте и пополнить кредиты',
  },
  {
    ...INSTALLATION,
    name: 'admindlcon',
    description: 'Включить AdminDLC для всех пользователей (только владельцы)',
  },
  {
    ...INSTALLATION,
    name: 'admindlcoff',
    description: 'Выключить AdminDLC для всех пользователей (только владельцы)',
  },
  {
    ...INSTALLATION,
    name: 'ban',
    description: 'Запретить пользователю использовать бота (только владельцы)',
    options: [
      {
        type: 3,
        name: 'user_id',
        description: 'Discord ID пользователя, которого нужно забанить',
        required: true,
        min_length: 1,
        max_length: 32,
      },
      {
        type: 3,
        name: 'reason',
        description: 'Причина бана (необязательно)',
        required: false,
        max_length: 300,
      },
    ],
  },
  {
    ...INSTALLATION,
    name: 'unban',
    description: 'Разрешить пользователю снова использовать бота (только владельцы)',
    options: [
      {
        type: 3,
        name: 'user_id',
        description: 'Discord ID пользователя, которого нужно разбанить',
        required: true,
        min_length: 1,
        max_length: 32,
      },
    ],
  },
]);

export async function registerCommands(rest, applicationId, devGuildId, logger) {
  if (devGuildId) {
    const data = await rest.put(Routes.applicationGuildCommands(applicationId, devGuildId), {
      body: COMMANDS,
    });
    logger?.info(`Slash-команды зарегистрированы в тестовом сервере ${devGuildId} (${data.length} шт.)`);
    return data;
  }

  const data = await rest.put(Routes.applicationCommands(applicationId), { body: COMMANDS });
  logger?.info(`Глобальные slash-команды зарегистрированы (${data.length} шт.)`);
  return data;
}
