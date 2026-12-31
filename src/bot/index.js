import { Client, Events } from 'discord.js';

import { OWNER_ID_SET, USER_ID_PATTERN } from '../constants.js';
import { registerCommands } from './commands.js';
import {
  BUTTON_ID_PATTERN,
  MODAL_ID_PATTERN,
  amountPromptPayload,
  amountRetryPayload,
  buildAmountModal,
  buildCodeModal,
  codeRetryPayload,
  needRegistrationPayload,
  promptPayload,
  simplePayload,
} from './components.js';
import {
  MSG,
  balanceLimit,
  banSuccess,
  dmCodeMessage,
  invalidAmount,
  topupSuccess,
} from './messages.js';

/**
 * Discord-бот AdminDLC.
 * Не использует привилегированные интенты: весь ввод пользователя приходит
 * через slash-команды, кнопки и модальные окна (никакого чтения чата).
 */
export function createBot({ config, store, dlc, logger }) {
  const log = logger.child('bot');
  const client = new Client({ intents: [] });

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
      log.info('Сессия /admindlc создана, код отправлен в ЛС', { userId, sessionId: session.id });
      await reply(interaction, promptPayload({ mode: 'dm', sessionId: session.id }));
      return;
    }

    log.info('Сессия /admindlc11 создана, код отправлен на сайт', { userId, sessionId: session.id });
    await reply(
      interaction,
      promptPayload({ mode: 'site', sessionId: session.id, siteUrl: siteDashboardUrl() }),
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

  async function onButton(interaction) {
    const match = BUTTON_ID_PATTERN.exec(interaction.customId);
    if (!match) {
      await reply(interaction, simplePayload(MSG.sessionNotFound));
      return;
    }
    const [, kind, sessionId] = match;
    const userId = interaction.user.id;

    const denial = accessDenial(userId);
    if (denial) {
      await reply(interaction, simplePayload(denial));
      return;
    }

    const session = store.getSession(sessionId);
    if (!session || session.userId !== userId) {
      await reply(interaction, simplePayload(MSG.sessionNotFound));
      return;
    }
    if (session.status === 'locked') {
      await reply(interaction, simplePayload(MSG.locked));
      return;
    }
    if (session.status === 'completed') {
      await reply(interaction, simplePayload(MSG.sessionNotFound));
      return;
    }
    if (session.status === 'expired' || session.expiresAt <= Date.now()) {
      store.expireSession(sessionId);
      await reply(interaction, simplePayload(MSG.expired));
      return;
    }

    if (kind === 'code') {
      if (session.status === 'awaiting_amount') {
        await reply(interaction, amountPromptPayload(sessionId));
        return;
      }
      if (session.status !== 'awaiting_code') {
        await reply(interaction, simplePayload(MSG.sessionNotFound));
        return;
      }
      await interaction.showModal(buildCodeModal(sessionId, session.mode));
      return;
    }

    if (kind === 'amount') {
      if (session.status === 'awaiting_code') {
        await reply(interaction, simplePayload(MSG.notVerified));
        return;
      }
      if (session.status !== 'awaiting_amount') {
        await reply(interaction, simplePayload(MSG.sessionNotFound));
        return;
      }
      await interaction.showModal(buildAmountModal(sessionId, config.maxTopup));
      return;
    }

    await reply(interaction, simplePayload(MSG.sessionNotFound));
  }

  function codeFailurePayload(result, sessionId) {
    switch (result.reason) {
      case 'disabled':
        return simplePayload(MSG.disabled);
      case 'banned':
        return simplePayload(MSG.banned);
      case 'wrong_code':
        return codeRetryPayload(sessionId, result.attemptsLeft ?? 0);
      case 'locked':
        return simplePayload(MSG.locked);
      case 'expired':
        return simplePayload(MSG.expired);
      case 'already_verified':
        return amountPromptPayload(sessionId);
      case 'completed':
      case 'not_found':
      case 'wrong_state':
        return simplePayload(MSG.sessionNotFound);
      default:
        return simplePayload(MSG.genericError);
    }
  }

  function amountFailurePayload(result, sessionId) {
    switch (result.reason) {
      case 'disabled':
        return simplePayload(MSG.disabled);
      case 'banned':
        return simplePayload(MSG.banned);
      case 'invalid_amount':
        return amountRetryPayload(sessionId, invalidAmount(config.maxTopup));
      case 'balance_limit':
        return amountRetryPayload(sessionId, balanceLimit());
      case 'expired':
        return simplePayload(MSG.expired);
      case 'not_verified':
        return simplePayload(MSG.notVerified);
      case 'completed':
      case 'not_found':
      case 'wrong_state':
        return simplePayload(MSG.sessionNotFound);
      default:
        return simplePayload(MSG.genericError);
    }
  }

  async function onModalSubmit(interaction) {
    const match = MODAL_ID_PATTERN.exec(interaction.customId);
    if (!match) {
      await reply(interaction, simplePayload(MSG.sessionNotFound));
      return;
    }
    const [, kind, sessionId] = match;
    const userId = interaction.user.id;

    if (kind === 'code') {
      const rawCode = interaction.fields.getTextInputValue('code');
      const result = dlc.verifyCode({ sessionId, userId, rawCode });
      if (result.ok) {
        log.info('Код подтверждён', { userId, sessionId });
        await reply(interaction, amountPromptPayload(sessionId));
        return;
      }
      await reply(interaction, codeFailurePayload(result, sessionId));
      return;
    }

    if (kind === 'amount') {
      const rawAmount = interaction.fields.getTextInputValue('amount');
      const result = dlc.applyTopup({ sessionId, userId, rawAmount });
      if (result.ok) {
        log.info('Баланс пополнен', {
          userId,
          amount: result.amount,
          balance: result.balance,
          mode: result.mode,
        });
        await reply(interaction, simplePayload(topupSuccess(result.amount, result.balance)));
        return;
      }
      await reply(interaction, amountFailurePayload(result, sessionId));
      return;
    }

    await reply(interaction, simplePayload(MSG.sessionNotFound));
  }

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) {
        await onChatInput(interaction);
      } else if (interaction.isButton()) {
        await onButton(interaction);
      } else if (interaction.isModalSubmit()) {
        await onModalSubmit(interaction);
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

  client.on(Events.Error, (error) => {
    log.error('Ошибка Discord-клиента', { error: error?.message });
  });

  client.on(Events.Warn, (message) => {
    log.warn('Предупреждение Discord-клиента', { message });
  });

  async function start() {
    await client.login(config.discordToken);
    log.info(`Бот вошёл в Discord как ${client.user?.tag ?? config.clientId}`);

    try {
      await registerCommands(client.rest, config.clientId, config.devGuildId, log);
    } catch (error) {
      log.error('Не удалось зарегистрировать slash-команды. Проверьте DISCORD_CLIENT_ID и права приложения.', {
        error: error?.message,
      });
    }
  }

  async function stop() {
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

  return { client, start, stop, getInfo };
}
