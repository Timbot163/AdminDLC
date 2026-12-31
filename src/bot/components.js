import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';

import { CODE_LENGTH } from '../constants.js';
import { MSG } from './messages.js';

export const BUTTON_ID_PATTERN = /^dlc_(code|amount)_([0-9a-f-]{36})$/;
export const MODAL_ID_PATTERN = /^dlc_modal_(code|amount)_([0-9a-f-]{36})$/;

export const codeButtonId = (sessionId) => `dlc_code_${sessionId}`;
export const amountButtonId = (sessionId) => `dlc_amount_${sessionId}`;
export const codeModalId = (sessionId) => `dlc_modal_code_${sessionId}`;
export const amountModalId = (sessionId) => `dlc_modal_amount_${sessionId}`;

const NO_MENTIONS = Object.freeze({ parse: [] });

function codeButton(sessionId, label = 'Ввести код') {
  return new ButtonBuilder()
    .setCustomId(codeButtonId(sessionId))
    .setLabel(label)
    .setStyle(ButtonStyle.Primary);
}

function amountButton(sessionId, label = 'Указать сумму') {
  return new ButtonBuilder()
    .setCustomId(amountButtonId(sessionId))
    .setLabel(label)
    .setStyle(ButtonStyle.Success);
}

export function promptPayload({ mode, sessionId, siteUrl }) {
  const row = new ActionRowBuilder().addComponents(codeButton(sessionId));
  if (mode === 'site' && siteUrl) {
    row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Открыть сайт').setURL(siteUrl));
  }
  return {
    content: mode === 'site' ? MSG.sitePrompt : MSG.dmPrompt,
    components: [row],
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  };
}

export function needRegistrationPayload(siteUrl) {
  const payload = {
    content: MSG.needSiteRegistration,
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  };
  if (siteUrl) {
    payload.components = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Открыть сайт').setURL(siteUrl),
      ),
    ];
  }
  return payload;
}

export function codeRetryPayload(sessionId, attemptsLeft) {
  return {
    content: `${MSG.wrongCode}\nОсталось попыток: ${attemptsLeft}.`,
    components: [new ActionRowBuilder().addComponents(codeButton(sessionId, 'Попробовать снова'))],
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  };
}

export function amountPromptPayload(sessionId) {
  return {
    content: MSG.codeCorrect,
    components: [new ActionRowBuilder().addComponents(amountButton(sessionId))],
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  };
}

export function amountRetryPayload(sessionId, content) {
  return {
    content,
    components: [new ActionRowBuilder().addComponents(amountButton(sessionId, 'Указать сумму снова'))],
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  };
}

export function simplePayload(content) {
  return { content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS };
}

export function buildCodeModal(sessionId, mode) {
  const input = new TextInputBuilder()
    .setCustomId('code')
    .setLabel('Код подтверждения')
    .setPlaceholder(mode === 'site' ? 'Код из личного кабинета' : 'Код из личных сообщений')
    .setStyle(TextInputStyle.Short)
    .setMinLength(CODE_LENGTH)
    .setMaxLength(CODE_LENGTH)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(codeModalId(sessionId))
    .setTitle('Введите код')
    .addComponents(new ActionRowBuilder().addComponents(input));
}

export function buildAmountModal(sessionId, maxTopup) {
  const input = new TextInputBuilder()
    .setCustomId('amount')
    .setLabel('Сколько кредитов пополнить?')
    .setPlaceholder(`Например, 500 (максимум ${maxTopup})`)
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(20)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(amountModalId(sessionId))
    .setTitle('Пополнение баланса')
    .addComponents(new ActionRowBuilder().addComponents(input));
}
