import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';

import { MSG } from './messages.js';

const NO_MENTIONS = Object.freeze({ parse: [] });

/** Упоминание только автора команды: остальные пользователи не получат пинг. */
export function userMentions(userId) {
  return { parse: [], users: [userId], repliedUser: false };
}

function withMention(userId, text) {
  return userId ? `<@${userId}>, ${text}` : text;
}

/**
 * Публичный ответ на команду /admindlc или /admindlc11.
 * Сообщение видно всем в канале; код и сумму пользователь пишет в чат.
 */
export function promptPayload({ mode, userId, siteUrl }) {
  const base = mode === 'site' ? MSG.sitePrompt : MSG.dmPrompt;
  let content = withMention(userId, base);
  if (mode === 'site' && siteUrl) content += `\n\nЛичный кабинет: ${siteUrl}`;
  return {
    content,
    allowedMentions: userMentions(userId),
  };
}

/** Публичное сообщение в рамках уже начатого диалога (код, сумма, результат). */
export function flowMessagePayload(text, userId) {
  return {
    content: withMention(userId, text),
    allowedMentions: userMentions(userId),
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

export function simplePayload(content) {
  return { content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS };
}
