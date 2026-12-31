import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';

import { OWNER_ID_SET, USER_ID_PATTERN } from '../constants.js';
import { createChatFlow } from './chat-flow.js';
import { registerCommands } from './commands.js';
import {
  flowMessagePayload,
  needRegistrationPayload,
  promptPayload,
  simplePayload,
} from './components.js';
import { MSG, banSuccess, dmCodeMessage } from './messages.js';

/**
 * Discord-бот AdminDLC.
 *
 * Код и сумму пользователь пишет обычными сообщениями в тот же канал,
 * где выполнил команду. Бот принимает ответ только от автора команды:
 * ожидание привязано к паре «канал + пользователь» (см. chat-flow.js).
 *
 * Чтобы читать сообщения в каналах сервера, включите в Developer Portal
 * привилегированный интент Message Content Intent (Bot → Privileged Gateway Intents).
 * В личных сообщениях с ботом содержимое доступно и без него.
 */
export function createBot({ config, store, dlc, logger }) {
  const log = logger.child('bot');
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel],
  });

  const chatFlow = createChatFlow({ dlc, maxTopup: config.maxTopup, logger: log });
  let sweepTimer = null;

  const siteHomeUrl = () => `${config.frontendUrl}/`;
  const siteDashboardUrl = () => `${config.frontendUrl}/#dashboard`;

  function accessDenial(userId) {
    if (!store.isEnabled()) return MSG.disabled;
    if (store.isBanned(userId)) return MSG.banned;
    return null;
  }

  async function reply(interaction, payload) {
    if (interaction.deferred || interaction.replied) return interaction.followUp(payload);
    return interaction.reply(payload);
  }

  async function handleOwnerCommand(interaction) {
    const userId = interaction.user.id;
    const commandName = interaction.commandName;

    if (!OWNER_ID_SET.has(userId)) {
      await reply(interaction, simplePayload(MSG.notOwner));
      return;
    }

    if (commandName === 'admindlcon') {
      store.setEnabled(true, userId);
      log.info('AdminDLC включён владельцем', { ownerId: userId });
      await reply(interaction, simplePayload(MSG.enabledByOwner));
      return;
    }

    if (commandName === 'admindlcoff') {
      store.setEnabled(false, userId);
      log.info('AdminDLC выключен владельцем', { ownerId: userId });
      await reply(interaction, simplePayload(MSG.disabledByOwner));
      return;
    }

    if (commandName === 'ban') {
      const targetId = interaction.options.getString('user_id', true).trim();
      const reason = (interaction.options.getString('reason') ?? '').trim();
      if (!USER_ID_PATTERN.test(targetId)) {
        await reply(interaction, simplePayload(MSG.invalidUserId));
        return;
      }
      if (OWNER_ID_SET.has(targetId)) {
        await reply(interaction, simplePayload(MSG.notOwnerCannotBeBanned));
        return;
      }
      const { wasBanned } = store.banUser(targetId, userId, reason || null);
      log.info(wasBanned ? 'Бан пользователя обновлён' : 'Пользователь забанен', {
        ownerId: userId,
        targetId,
      });
      await reply(interaction, simplePayload(banSuccess(targetId, reason, wasBanned)));
      return;
    }

    if (commandName === 'unban') {
      const targetId = interaction.options.getString('user_id', true).trim();
      if (!USER_ID_PATTERN.test(targetId)) {
        await reply(interaction, simplePayload(MSG.invalidUserId));
        return;
      }
      const { wasBanned } = store.unbanUser(targetId, userId);
      log.info(wasBanned ? 'Пользователь разбанен' : 'Попытка разбана: пользователь не в бан-листе', {
        ownerId: userId,
        targetId,
      });
      await reply(interaction, simplePayload(wasBanned ? MSG.unbanSuccess : MSG.notBanned));
      return;
    }

    await reply(interaction, simplePayload(MSG.genericError));
  }

  async function handleDlcCommand(interaction, mode) {
    const userId = interaction.user.id;
    const denial = accessDenial(userId);
    if (denial) {
      await reply(interaction, simplePayload(denial));
      return;
    }

    if (mode === 'site') {
      if (!config.oauthConfigured) {
        await reply(interaction, simplePayload(MSG.siteNotConfigured));
        return;
      }
      const user = store.getUser(userId);
      if (!user?.registered) {
        await reply(interaction, needRegistrationPayload(siteHomeUrl()));
        return;
      }
    }

    if (!interaction.channelId) {
      await reply(interaction, simplePayload(MSG.genericError));
      return;
    }

    // Повторный запуск команды в том же канале заменяет прошлую сессию.
    const previous = chatFlow.cancelPending(interaction.channelId, userId);
    if (previous) store.expireSession(previous.sessionId);

    const { session, code } = dlc.createSession({ userId, mode });

    if (mode === 'dm') {
      try {
        await interaction.user.send({
          content: dmCodeMessage(code, config.codeTtlSeconds),
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        store.expireSession(session.id);
        log.warn('Не удалось отправить код в личные сообщения', {
          userId,
          discordCode: error?.code ?? null,
          error: error?.message,
        });
        await reply(interaction, simplePayload(MSG.dmSendFailed));
        return;
      }
      chatFlow.setPending({
        channelId: interaction.channelId,
        userId,
        sessionId: session.id,
        mode,
        expiresAt: session.expiresAt,
      });
      log.info('Сессия /admindlc создана, код отправлен в ЛС', { userId, sessionId: session.id });
      await reply(interaction, promptPayload({ mode: 'dm', userId }));
      return;
    }

    chatFlow.setPending({
      channelId: interaction.channelId,
      userId,
      sessionId: session.id,
      mode,
      expiresAt: session.expiresAt,
    });
    log.info('Сессия /admindlc11 создана, код отправлен на сайт', { userId, sessionId: session.id });
    await reply(
      interaction,
      promptPayload({ mode: 'site', userId, siteUrl: siteDashboardUrl() }),
    );
  }

  async function onChatInput(interaction) {
    const name = interaction.commandName;
    if (name === 'admindlcon' || name === 'admindlcoff' || name === 'ban' || name === 'unban') {
      await handleOwnerCommand(interaction);
      return;
    }
    if (name === 'admindlc') {
      await handleDlcCommand(interaction, 'dm');
      return;
    }
    if (name === 'admindlc11') {
      await handleDlcCommand(interaction, 'site');
      return;
    }
    await reply(interaction, simplePayload(MSG.genericError));
  }

  async function onUserMessage(message) {
    if (message.author?.bot || message.system || message.webhookId) return;
    const content = message.content ?? '';
    if (!content.trim()) return;

    const outcome = chatFlow.handleUserMessage({
      channelId: message.channelId,
      userId: message.author.id,
      content,
    });
    if (!outcome) return;

    if (outcome.topup) {
      log.info('Баланс пополнен', {
        userId: message.author.id,
        amount: outcome.topup.amount,
        balance: outcome.topup.balance,
        mode: outcome.topup.mode,
      });
    }

    await message.reply(flowMessagePayload(outcome.text, message.author.id));
  }

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) {
        await onChatInput(interaction);
      }
    } catch (error) {
      log.error('Ошибка обработки взаимодействия', {
        error: error?.stack || String(error),
        type: interaction.type,
        name: interaction.commandName ?? interaction.customId ?? null,
      });
      try {
        if (interaction.isRepliable()) {
          await reply(interaction, simplePayload(MSG.genericError));
        }
      } catch (replyError) {
        log.debug('Не удалось сообщить об ошибке пользователю', { error: replyError?.message });
      }
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    try {
      await onUserMessage(message);
    } catch (error) {
      log.error('Ошибка обработки сообщения в чате', {
        error: error?.stack || String(error),
        userId: message.author?.id ?? null,
      });
    }
  });

  client.on(Events.Error, (error) => {
    log.error('Ошибка Discord-клиента', { error: error?.message });
  });

  client.on(Events.Warn, (message) => {
    log.warn('Предупреждение Discord-клиента', { message });
  });

  async function start() {
    await client.login(config.discordToken);
    log.info(`Бот вошёл в Discord как ${client.user?.tag ?? config.clientId}`);

    sweepTimer = setInterval(() => {
      chatFlow.sweep();
    }, 60 * 1000);
    sweepTimer.unref?.();

    try {
      await registerCommands(client.rest, config.clientId, config.devGuildId, log);
    } catch (error) {
      log.error('Не удалось зарегистрировать slash-команды. Проверьте DISCORD_CLIENT_ID и права приложения.', {
        error: error?.message,
      });
    }
  }

  async function stop() {
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    try {
      client.destroy();
    } catch (error) {
      log.debug('Ошибка при остановке Discord-клиента', { error: error?.message });
    }
  }

  function getInfo() {
    const user = client.user;
    if (!user) return null;
    return {
      id: user.id,
      tag: user.tag,
      username: user.username,
      avatarUrl: user.displayAvatarURL({ extension: 'png', size: 128 }),
    };
  }

  return { client, chatFlow, start, stop, getInfo };
}
