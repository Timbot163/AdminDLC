import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import { MessageFlags, Routes } from 'discord.js';

import {
  BUTTON_ID_PATTERN,
  MODAL_ID_PATTERN,
  amountButtonId,
  amountModalId,
  amountPromptPayload,
  amountRetryPayload,
  buildAmountModal,
  buildCodeModal,
  codeButtonId,
  codeModalId,
  codeRetryPayload,
  needRegistrationPayload,
  promptPayload,
  simplePayload,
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

const SESSION_ID = '0b31f4c8-6a0e-4a8e-9d0e-7a1f0c2d3e4f';

function digits(text) {
  return text.replace(/\D/g, '');
}

test('тексты команды /admindlc соответствуют сценарию', () => {
  assert.equal(MSG.disabled, '⛔ AdminDLC выключен для всех пользователей.');
  assert.equal(MSG.dmPrompt, '📩 Код отправлен вам в личные сообщения.\n\nВведите код, который отправил вам администратор в Личные Сообщения.');
  assert.equal(MSG.codeCorrect, '✅ Код правильный.\n\nСколько кредитов хотите пополнить?');
  assert.equal(MSG.wrongCode, '❌ Неправильный код.');
  assert.match(MSG.locked, /Попытки исчерпаны/);
  assert.match(MSG.banned, /забанены/);
  assert.match(MSG.notOwner, /только владельцам/);
  assert.match(MSG.needSiteRegistration, /зарегистрируйтесь на сайте через Discord/);
  assert.match(MSG.sitePrompt, /Код отправлен на сайт/);
  assert.match(MSG.siteNotConfigured, /DISCORD_CLIENT_SECRET/);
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

test('payload-ы всегда ephemeral, без упоминаний и с правильными кнопками', () => {
  const dm = promptPayload({ mode: 'dm', sessionId: SESSION_ID });
  assert.equal(dm.flags, MessageFlags.Ephemeral);
  assert.deepEqual(dm.content, MSG.dmPrompt);
  assert.deepEqual(dm.allowedMentions, { parse: [] });
  const dmRow = dm.components[0].toJSON();
  assert.equal(dmRow.components.length, 1);
  assert.equal(dmRow.components[0].custom_id, `dlc_code_${SESSION_ID}`);
  assert.equal(dmRow.components[0].label, 'Ввести код');
  assert.equal(dmRow.components[0].style, 1);

  const site = promptPayload({ mode: 'site', sessionId: SESSION_ID, siteUrl: 'https://example.com/#dashboard' });
  assert.equal(site.flags, MessageFlags.Ephemeral);
  assert.equal(site.content, MSG.sitePrompt);
  const siteRow = site.components[0].toJSON();
  assert.equal(siteRow.components.length, 2);
  assert.equal(siteRow.components[1].style, 5, 'ссылка на сайт — Link-кнопка');
  assert.equal(siteRow.components[1].url, 'https://example.com/#dashboard');

  const siteNoUrl = promptPayload({ mode: 'site', sessionId: SESSION_ID });
  assert.equal(siteNoUrl.components[0].toJSON().components.length, 1);

  const missingSite = needRegistrationPayload('https://example.com/');
  assert.equal(missingSite.flags, MessageFlags.Ephemeral);
  assert.equal(missingSite.content, MSG.needSiteRegistration);
  assert.equal(missingSite.components[0].toJSON().components[0].url, 'https://example.com/');
  assert.equal(needRegistrationPayload(null).components, undefined);

  const retry = codeRetryPayload(SESSION_ID, 3);
  assert.match(retry.content, /Неправильный код/);
  assert.match(retry.content, /Осталось попыток: 3/);
  const retryButton = retry.components[0].toJSON().components[0];
  assert.equal(retryButton.custom_id, `dlc_code_${SESSION_ID}`);
  assert.equal(retryButton.label, 'Попробовать снова');

  const amountPrompt = amountPromptPayload(SESSION_ID);
  assert.equal(amountPrompt.content, MSG.codeCorrect);
  const amountButton = amountPrompt.components[0].toJSON().components[0];
  assert.equal(amountButton.custom_id, `dlc_amount_${SESSION_ID}`);
  assert.equal(amountButton.style, 3);
  assert.equal(amountPrompt.flags, MessageFlags.Ephemeral);

  const amountRetry = amountRetryPayload(SESSION_ID, 'Ошибка суммы');
  assert.equal(amountRetry.content, 'Ошибка суммы');
  assert.equal(amountRetry.components[0].toJSON().components[0].label, 'Указать сумму снова');

  const plain = simplePayload('текст');
  assert.deepEqual({ ...plain }, { content: 'текст', flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
});

test('customId кнопок и модалок соответствуют шаблонам', () => {
  for (const customId of [codeButtonId(SESSION_ID), amountButtonId(SESSION_ID)]) {
    const match = BUTTON_ID_PATTERN.exec(customId);
    assert.ok(match, customId);
    assert.equal(match[2], SESSION_ID);
  }
  for (const customId of [codeModalId(SESSION_ID), amountModalId(SESSION_ID)]) {
    const match = MODAL_ID_PATTERN.exec(customId);
    assert.ok(match, customId);
    assert.equal(match[2], SESSION_ID);
  }

  for (const bad of ['dlc_code_short', 'dlc_other_' + SESSION_ID, 'xdlc_code_' + SESSION_ID, `dlc-code-${SESSION_ID}`]) {
    assert.equal(BUTTON_ID_PATTERN.test(bad), false, bad);
    assert.equal(MODAL_ID_PATTERN.test(bad), false, bad);
  }
  assert.equal(BUTTON_ID_PATTERN.test(codeModalId(SESSION_ID)), false);
  assert.equal(MODAL_ID_PATTERN.test(codeButtonId(SESSION_ID)), false);

  const randomId = crypto.randomUUID();
  assert.ok(BUTTON_ID_PATTERN.test(codeButtonId(randomId)));
  assert.ok(MODAL_ID_PATTERN.test(amountModalId(randomId)));
});

test('модальные окна кода и суммы собираются корректно', () => {
  const dmModal = buildCodeModal(SESSION_ID, 'dm').toJSON();
  assert.equal(dmModal.custom_id, `dlc_modal_code_${SESSION_ID}`);
  assert.equal(dmModal.title, 'Введите код');
  const dmInput = dmModal.components[0].components[0];
  assert.equal(dmInput.custom_id, 'code');
  assert.equal(dmInput.min_length, 8);
  assert.equal(dmInput.max_length, 8);
  assert.equal(dmInput.required, true);
  assert.equal(dmInput.style, 1);
  assert.equal(dmInput.placeholder, 'Код из личных сообщений');

  const siteModal = buildCodeModal(SESSION_ID, 'site').toJSON();
  assert.equal(siteModal.components[0].components[0].placeholder, 'Код из личного кабинета');

  const amountModal = buildAmountModal(SESSION_ID, 1_000_000_000).toJSON();
  assert.equal(amountModal.custom_id, `dlc_modal_amount_${SESSION_ID}`);
  assert.equal(amountModal.title, 'Пополнение баланса');
  const amountInput = amountModal.components[0].components[0];
  assert.equal(amountInput.custom_id, 'amount');
  assert.equal(amountInput.required, true);
  assert.equal(amountInput.min_length, 1);
  assert.equal(amountInput.max_length, 20);
  assert.ok(amountInput.placeholder.includes('500'));
  assert.ok(amountInput.placeholder.includes('1000000000'));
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
