import assert from 'node:assert/strict';
import test from 'node:test';

import { MessageFlags, Routes } from 'discord.js';

import {
  flowMessagePayload,
  needRegistrationPayload,
  promptPayload,
  simplePayload,
  userMentions,
} from '../src/bot/components.js';
import { COMMANDS, registerCommands } from '../src/bot/commands.js';
import {
  MSG,
  balanceLimit,
  banSuccess,
  dmCodeMessage,
  invalidAmount,
  topupSuccess,
} from '../src/bot/messages.js';

const USER_ID = '500000000000000001';

function digits(text) {
  return text.replace(/\D/g, '');
}

test('тексты команды /admindlc соответствуют сценарию', () => {
  assert.equal(MSG.disabled, '⛔ AdminDLC выключен для всех пользователей.');
  assert.match(MSG.dmPrompt, /Код отправлен вам в личные сообщения/);
  assert.match(MSG.dmPrompt, /введите код, который отправил вам администратор в Личные Сообщения/i);
  assert.match(MSG.dmPrompt, /напишите его в этот чат/i);
  assert.match(MSG.codeCorrect, /✅ Код правильный/);
  assert.match(MSG.codeCorrect, /Сколько кредитов хотите пополнить\?/);
  assert.match(MSG.codeCorrect, /Напишите сумму.*в этот чат/);
  assert.equal(MSG.wrongCode, '❌ Неправильный код.');
  assert.match(MSG.locked, /Попытки исчерпаны/);
  assert.match(MSG.banned, /забанены/);
  assert.match(MSG.notOwner, /только владельцам/);
  assert.match(MSG.needSiteRegistration, /зарегистрируйтесь на сайте через Discord/);
  assert.match(MSG.sitePrompt, /Код отправлен на сайт/);
  assert.match(MSG.sitePrompt, /напишите его в этот чат/i);
  assert.match(MSG.siteNotConfigured, /DISCORD_CLIENT_SECRET/);
  assert.match(MSG.dmOnlyPrompt, /не может читать сообщения/);
  assert.match(MSG.siteDmPrompt, /в личных сообщениях с ботом/);
  assert.match(MSG.siteFallbackNote, /введите код в личных сообщениях с ботом/);
});

test('сообщение с кодом в ЛС содержит код и срок действия', () => {
  const message = dmCodeMessage('G3y71OjK', 600);
  assert.ok(message.includes('G3y71OjK'));
  assert.ok(message.includes('10 мин.'));
  assert.ok(message.includes('Никому не сообщайте код'));

  assert.ok(dmCodeMessage('G3y71OjK', 90).includes('90 сек.'));
});

test('сообщение об успешном пополнении и сумме', () => {
  const message = topupSuccess(500, 12480);
  assert.match(message, /Вы пополнили баланс на 500 кредитов\./);
  assert.equal(digits(message).includes('12480'), true);
  assert.match(message, /Сколько кредитов на балансе/);

  assert.match(topupSuccess(1, 1), /на 1 кредит\./);
  assert.match(topupSuccess(2, 2), /на 2 кредита\./);
  assert.match(topupSuccess(5, 5), /на 5 кредитов\./);
  assert.match(topupSuccess(11, 11), /на 11 кредитов\./);
  assert.match(topupSuccess(21, 21), /на 21 кредит\./);
  assert.match(topupSuccess(1002, 1002).replace(/\s/g, ' '), /на 1 002 кредита\./);

  const hint = invalidAmount(1_000_000_000);
  assert.ok(hint.includes('Некорректная сумма'));
  assert.ok(hint.includes('от 1 до'));
  assert.ok(hint.includes('например 500'));
  assert.match(balanceLimit(), /максимум/);
});

test('сообщения владельцу о бане', () => {
  const fresh = banSuccess('500000000000000001', null, false);
  assert.ok(fresh.includes('500000000000000001'));
  assert.ok(fresh.includes('забанен'));
  assert.equal(fresh.includes('Причина'), false);

  const updated = banSuccess('500000000000000001', 'спам', true);
  assert.ok(updated.includes('обновлён'));
  assert.ok(updated.includes('Причина: спам'));
});

test('ответ на команду публичный: без ephemeral и без кнопок ввода', () => {
  const dm = promptPayload({ mode: 'dm', userId: USER_ID });
  assert.equal(dm.flags, undefined, 'сообщение видно всем в канале');
  assert.equal(dm.components, undefined, 'кнопки «Ввести код» больше нет');
  assert.ok(dm.content.startsWith(`<@${USER_ID}>, `));
  assert.ok(dm.content.includes(MSG.dmPrompt));
  assert.deepEqual(dm.allowedMentions, { parse: [], users: [USER_ID], repliedUser: false });

  const site = promptPayload({
    mode: 'site',
    userId: USER_ID,
    siteUrl: 'https://example.com/#dashboard',
  });
  assert.equal(site.flags, undefined);
  assert.equal(site.components, undefined);
  assert.ok(site.content.includes(MSG.sitePrompt));
  assert.ok(site.content.includes('Личный кабинет: https://example.com/#dashboard'));
  assert.deepEqual(site.allowedMentions.users, [USER_ID]);

  const siteNoUrl = promptPayload({ mode: 'site', userId: USER_ID });
  assert.equal(siteNoUrl.content.includes('Личный кабинет:'), false);

  const flow = flowMessagePayload(MSG.codeCorrect, USER_ID);
  assert.equal(flow.flags, undefined, 'ответы в диалоге тоже публичные');
  assert.equal(flow.components, undefined);
  assert.equal(flow.content, `<@${USER_ID}>, ${MSG.codeCorrect}`);
  assert.deepEqual(flow.allowedMentions, userMentions(USER_ID));
});

test('служебные ответы остаются ephemeral, ссылка на сайт — Link-кнопка', () => {
  const missingSite = needRegistrationPayload('https://example.com/');
  assert.equal(missingSite.flags, MessageFlags.Ephemeral);
  assert.equal(missingSite.content, MSG.needSiteRegistration);
  assert.equal(missingSite.components[0].toJSON().components[0].url, 'https://example.com/');
  assert.equal(missingSite.components[0].toJSON().components[0].label, 'Открыть сайт');
  assert.equal(needRegistrationPayload(null).components, undefined);

  const plain = simplePayload('текст');
  assert.deepEqual({ ...plain }, { content: 'текст', flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
});

test('список команд: шесть штук, установка на сервер и пользователю, контексты', () => {
  assert.deepEqual(
    COMMANDS.map((command) => command.name),
    ['admindlc', 'admindlc11', 'admindlcon', 'admindlcoff', 'ban', 'unban'],
  );

  for (const command of COMMANDS) {
    assert.equal(command.type, 1, command.name);
    assert.deepEqual(command.integration_types, [0, 1], command.name);
    assert.deepEqual(command.contexts, [0, 1, 2], command.name);
    assert.equal(typeof command.description, 'string');
    assert.ok(command.description.length > 3 && command.description.length <= 100);
  }

  const ban = COMMANDS.find((command) => command.name === 'ban');
  assert.equal(ban.options[0].name, 'user_id');
  assert.equal(ban.options[0].type, 3);
  assert.equal(ban.options[0].required, true);
  assert.equal(ban.options[1].name, 'reason');
  assert.equal(ban.options[1].required, false);

  const unban = COMMANDS.find((command) => command.name === 'unban');
  assert.equal(unban.options.length, 1);
  assert.equal(unban.options[0].name, 'user_id');
  assert.equal(unban.options[0].required, true);
});

test('registerCommands: глобальная регистрация и регистрация в тестовом сервере', async () => {
  const calls = [];
  const rest = {
    async put(route, options) {
      calls.push({ route, options });
      return options.body;
    },
  };

  await registerCommands(rest, 'app-id', '', null);
  assert.equal(calls[0].route, Routes.applicationCommands('app-id'));
  assert.equal(calls[0].options.body, COMMANDS);

  await registerCommands(rest, 'app-id', '987654321098765432', null);
  assert.equal(calls[1].route, Routes.applicationGuildCommands('app-id', '987654321098765432'));
  assert.equal(calls[1].options.body, COMMANDS);
});
