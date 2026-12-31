import assert from 'node:assert/strict';
import test from 'node:test';

import { createChatFlow } from '../src/bot/chat-flow.js';
import { MSG, invalidAmount, topupSuccess } from '../src/bot/messages.js';
import {
  OTHER_USER_ID,
  OWNER_ID,
  USER_ID,
  createTestContext,
} from './helpers.js';

const CHANNEL_ID = '900000000000000001';
const OTHER_CHANNEL_ID = '900000000000000002';
const MAX_TOPUP = 1_000_000_000;

function setup(options = {}) {
  const ctx = createTestContext(options);
  const flow = createChatFlow({
    dlc: ctx.dlc,
    maxTopup: MAX_TOPUP,
    now: () => ctx.clock.now,
    logger: ctx.logger,
  });

  function startSession({ mode = 'site', userId = USER_ID, channelId = CHANNEL_ID } = {}) {
    flow.cancelPending(channelId, userId);
    const { session, code } = ctx.dlc.createSession({ userId, mode });
    flow.setPending({ channelId, userId, sessionId: session.id, mode, expiresAt: session.expiresAt });
    return { session, code };
  }

  return { ...ctx, flow, startSession };
}

test('полный сценарий в чате: код → сумма → баланс', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const { session, code } = startSession();
  assert.equal(flow.size, 1);

  const wrong = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: 'WRONG123' });
  assert.equal(wrong.text, `${MSG.wrongCode}\nОсталось попыток: 4.`);
  assert.equal(flow.size, 1, 'после ошибки диалог продолжается');

  const ok = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code });
  assert.deepEqual(ok, { kind: 'code_ok', text: MSG.codeCorrect });
  assert.equal(flow.size, 1);
  assert.equal(store.getSession(session.id).status, 'awaiting_amount');

  const bad = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: 'не сумма' });
  assert.equal(bad.text, invalidAmount(MAX_TOPUP));
  assert.equal(flow.size, 1, 'после ошибки в сумме диалог продолжается');

  const done = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: '250' });
  assert.equal(done.kind, 'topup');
  assert.equal(done.text, topupSuccess(250, 250));
  assert.deepEqual(done.topup, { amount: 250, balance: 250, mode: 'site' });
  assert.equal(flow.size, 0, 'после успеха ожидание снимается');
  assert.equal(store.getUser(USER_ID).balance, 250);
  assert.equal(store.getSession(session.id).status, 'completed');

  const after = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code });
  assert.equal(after, null, 'повторное сообщение после завершения игнорируется');
});

test('сумма принимается в формате с пробелами и только от автора команды', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const { code } = startSession({ mode: 'dm' });
  flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code });
  const done = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: '1 000' });
  assert.equal(done.kind, 'topup');
  assert.equal(done.topup.amount, 1000);
  assert.equal(done.topup.balance, 1000);
  assert.equal(done.topup.mode, 'dm');
  assert.equal(store.getUser(USER_ID).balance, 1000);
});

test('сообщения других пользователей и других каналов игнорируются', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const { session, code } = startSession();

  assert.equal(
    flow.handleUserMessage({ channelId: CHANNEL_ID, userId: OTHER_USER_ID, content: code }),
    null,
    'чужой пользователь не может ввести код',
  );
  assert.equal(
    flow.handleUserMessage({ channelId: OTHER_CHANNEL_ID, userId: USER_ID, content: code }),
    null,
    'в другом канале ожидания нет',
  );
  assert.equal(store.getSession(session.id).attempts, 0, 'чужие сообщения не тратят попытки');
  assert.equal(store.getSession(session.id).status, 'awaiting_code');
  assert.equal(store.getUser(USER_ID)?.balance ?? 0, 0);

  const wrongFromOther = flow.handleUserMessage({
    channelId: CHANNEL_ID,
    userId: OTHER_USER_ID,
    content: 'WRONG123',
  });
  assert.equal(wrongFromOther, null);

  const ok = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code });
  assert.equal(ok.kind, 'code_ok');

  assert.equal(
    flow.handleUserMessage({ channelId: CHANNEL_ID, userId: OTHER_USER_ID, content: '999' }),
    null,
    'чужой пользователь не может указать сумму',
  );
  assert.equal(store.getUser(USER_ID)?.balance ?? 0, 0);

  const done = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: '300' });
  assert.equal(done.kind, 'topup');
  assert.equal(done.topup.balance, 300);
  assert.equal(store.getUser(OTHER_USER_ID), null, 'чужому пользователю ничего не начислено');
});

test('пустые сообщения не расходуют попытки', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const { session } = startSession();
  assert.equal(flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: '   ' }), null);
  assert.equal(store.getSession(session.id).attempts, 0);
  assert.equal(flow.size, 1);
});

test('пять неверных кодов блокируют сессию', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const { session } = startSession();
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const result = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: `BAD0000${attempt}` });
    assert.equal(result.text, `${MSG.wrongCode}\nОсталось попыток: ${5 - attempt}.`);
  }
  const locked = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: 'BAD00005' });
  assert.equal(locked.text, MSG.locked);
  assert.equal(store.getSession(session.id).status, 'locked');
  assert.equal(flow.size, 0);
  assert.equal(flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: 'BAD00006' }), null);
});

test('истёкшее ожидание отвечает один раз и очищается', (t) => {
  const { flow, clock, startSession, close } = setup();
  t.after(close);

  startSession();
  clock.advance(600_000 + 1);
  assert.equal(flow.size, 1, 'запись ещё не удалена до обращения или sweep');

  const expired = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: 'anything' });
  assert.equal(expired.kind, 'expired');
  assert.equal(expired.text, MSG.expired);
  assert.equal(flow.size, 0);
  assert.equal(flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: 'anything' }), null);
});

test('sweep удаляет истёкшие ожидания', (t) => {
  const { flow, clock, startSession, close } = setup();
  t.after(close);

  startSession();
  startSession({ userId: OTHER_USER_ID });
  assert.equal(flow.size, 2);
  assert.equal(flow.sweep(), 0);

  clock.advance(600_000);
  assert.equal(flow.sweep(), 2);
  assert.equal(flow.size, 0);
});

test('повторный запуск команды в том же канале заменяет прошлую сессию', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const first = startSession();
  const second = startSession();
  assert.notEqual(first.session.id, second.session.id);
  assert.equal(store.getSession(first.session.id).status, 'expired');
  assert.equal(flow.size, 1);

  const withOldCode = flow.handleUserMessage({
    channelId: CHANNEL_ID,
    userId: USER_ID,
    content: first.code,
  });
  assert.match(withOldCode.text, /Неправильный код/);
  const withNewCode = flow.handleUserMessage({
    channelId: CHANNEL_ID,
    userId: USER_ID,
    content: second.code,
  });
  assert.equal(withNewCode.kind, 'code_ok');
});

test('выключение AdminDLC посреди диалога закрывает ожидание', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const { code } = startSession();
  store.setEnabled(false, OWNER_ID);
  const result = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code });
  assert.equal(result.text, MSG.disabled);
  assert.equal(flow.size, 0);

  store.setEnabled(true, OWNER_ID);
  const again = startSession();
  flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: again.code });
  store.setEnabled(false, OWNER_ID);
  const amount = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: '500' });
  assert.equal(amount.text, MSG.disabled);
  assert.equal(flow.size, 0);
  assert.equal(store.getUser(USER_ID)?.balance ?? 0, 0);
});

test('бан посреди диалога закрывает ожидание', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const { code } = startSession();
  store.banUser(USER_ID, OWNER_ID, 'спам');
  const result = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code });
  assert.equal(result.text, MSG.banned);
  assert.equal(flow.size, 0);
  assert.equal(flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code }), null);
});

test('некорректные суммы не закрывают диалог', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const { code } = startSession();
  flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code });
  for (const bad of ['0', '-5', '1.5', 'abc', String(MAX_TOPUP + 1), '']) {
    const result = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: bad });
    if (bad === '') {
      assert.equal(result, null);
    } else {
      assert.equal(result.text, invalidAmount(MAX_TOPUP), `сумма ${JSON.stringify(bad)}`);
    }
  }
  assert.equal(flow.size, 1);
  assert.equal(store.getUser(USER_ID)?.balance ?? 0, 0);

  const done = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: '500' });
  assert.equal(done.kind, 'topup');
  assert.equal(done.topup.balance, 500);
});

test('одна сессия принимает код и сумму и в канале, и в ЛС (вопрос из приложения)', (t) => {
  const { flow, store, startSession, close } = setup();
  t.after(close);

  const DM_CHANNEL_ID = '900000000000000077';
  const { session, code } = startSession({ mode: 'dm' });
  flow.setPending({ channelId: DM_CHANNEL_ID, userId: USER_ID, sessionId: session.id, mode: 'dm', expiresAt: session.expiresAt });
  assert.equal(flow.size, 2);

  const wrongInDm = flow.handleUserMessage({ channelId: DM_CHANNEL_ID, userId: USER_ID, content: 'WRONG999' });
  assert.equal(wrongInDm.text, `${MSG.wrongCode}\nОсталось попыток: 4.`);

  const okInChat = flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: code });
  assert.equal(okInChat.kind, 'code_ok');
  assert.equal(flow.size, 2, 'ожидание остаётся в обоих чатах до ввода суммы');

  const doneInDm = flow.handleUserMessage({ channelId: DM_CHANNEL_ID, userId: USER_ID, content: '50' });
  assert.equal(doneInDm.kind, 'topup');
  assert.equal(doneInDm.topup.balance, 50);
  assert.equal(flow.size, 0, 'после успеха ожидание снимается во всех чатах');
  assert.equal(store.getSession(session.id).status, 'completed');
  assert.equal(flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: '50' }), null);
});

test('cancelPendingForUser отменяет ожидания пользователя во всех каналах', (t) => {
  const { flow, startSession, close } = setup();
  t.after(close);

  const DM_CHANNEL_ID = '900000000000000078';
  const first = startSession();
  flow.setPending({ channelId: DM_CHANNEL_ID, userId: USER_ID, sessionId: first.session.id, mode: 'dm', expiresAt: first.session.expiresAt });
  startSession({ userId: OTHER_USER_ID });
  assert.equal(flow.size, 3);

  const removed = flow.cancelPendingForUser(USER_ID);
  assert.equal(removed.length, 1);
  assert.equal(removed[0].sessionId, first.session.id);
  assert.equal(flow.size, 1, 'ожидание другого пользователя не тронуто');
  assert.equal(flow.handleUserMessage({ channelId: CHANNEL_ID, userId: USER_ID, content: first.code }), null);
  assert.equal(flow.handleUserMessage({ channelId: DM_CHANNEL_ID, userId: USER_ID, content: first.code }), null);
});

test('cancelPending возвращает прошлое ожидание и удаляет его', (t) => {
  const { flow, startSession, close } = setup();
  t.after(close);

  const { session } = startSession();
  const cancelled = flow.cancelPending(CHANNEL_ID, USER_ID);
  assert.equal(cancelled.sessionId, session.id);
  assert.equal(flow.size, 0);
  assert.equal(flow.cancelPending(CHANNEL_ID, USER_ID), null);
});
