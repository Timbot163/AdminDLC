import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_BALANCE } from '../src/constants.js';
import { createTestContext, OWNER_ID, OTHER_USER_ID, USER_ID } from './helpers.js';

function setup(t, options) {
  const ctx = createTestContext(options);
  t.after(() => ctx.close());
  return ctx;
}

test('сессия: код из 8 символов, в БД нет открытого кода', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });

  assert.match(code, /^[A-Za-z0-9]{8}$/);
  assert.equal(session.status, 'awaiting_code');
  assert.equal(session.mode, 'dm');
  assert.equal(session.attempts, 0);
  assert.equal(session.createdAt, ctx.clock.now);
  assert.equal(session.expiresAt, ctx.clock.now + 600_000);
  assert.equal(session.codeEnc, null);

  const row = ctx.db.prepare('SELECT * FROM dlc_sessions WHERE id = ?').get(session.id);
  assert.equal(row.code_hash, session.codeHash);
  assert.notEqual(row.code_hash, code);
  assert.equal(row.code_enc, null);
  assert.equal(Object.values(row).includes(code), false);
});

test('site-сессия: код зашифрован для доставки на сайт и расшифровывается', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });

  assert.equal(session.mode, 'site');
  assert.ok(session.codeEnc);
  assert.equal(session.codeEnc.split('.').length, 3);
  assert.equal(Object.values(session).includes(code), false);
  assert.equal(ctx.codeCrypto.decryptCode(session.id, session.codeEnc), code);
  assert.notEqual(session.codeHash, code);
});

test('неверный код уменьшает попытки, правильный переводит к сумме', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const result = ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: 'Wrong123' });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'wrong_code');
    assert.equal(result.attemptsLeft, 5 - attempt);
    assert.equal(ctx.store.getSession(session.id).attempts, attempt);
    assert.equal(ctx.store.getSession(session.id).status, 'awaiting_code');
  }

  const verified = ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: ` ${code} ` });
  assert.equal(verified.ok, true);
  assert.equal(verified.session.status, 'awaiting_amount');
  assert.equal(verified.attemptsLeft, null);
  assert.equal(verified.session.verifiedAt, ctx.clock.now);

  const again = ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code });
  assert.deepEqual(again, { ok: false, reason: 'already_verified' });
});

test('пятая ошибка блокирует сессию, правильный код после блокировки не помогает', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const result = ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: 'bad-code' });
    assert.equal(result.reason, 'wrong_code');
    assert.equal(result.attemptsLeft, 5 - attempt);
  }
  const fifth = ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: 'bad-code' });
  assert.deepEqual(fifth, { ok: false, reason: 'locked', attemptsLeft: 0 });
  assert.equal(ctx.store.getSession(session.id).status, 'locked');

  const afterLock = ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code });
  assert.deepEqual(afterLock, { ok: false, reason: 'locked', attemptsLeft: 0 });
  assert.equal(ctx.store.getSession(session.id).status, 'locked');

  const topup = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '100' });
  assert.deepEqual(topup, { ok: false, reason: 'locked', attemptsLeft: 0 });
});

test('код чувствителен к регистру и пробелам внутри', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });
  const swapped = code
    .split('')
    .map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase()))
    .join('');
  const result = ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: swapped });
  if (swapped !== code) {
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'wrong_code');
  }
});

test('полный сценарий: код → сумма → баланс, повтор невозможен', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });

  const verified = ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code });
  assert.equal(verified.ok, true);
  assert.equal(verified.session.status, 'awaiting_amount');

  const result = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '500' });
  assert.equal(result.ok, true);
  assert.equal(result.amount, 500);
  assert.equal(result.balance, 500);
  assert.equal(result.mode, 'dm');
  assert.equal(typeof result.transactionId, 'number');

  const user = ctx.store.getUser(USER_ID);
  assert.equal(user.balance, 500);
  assert.equal(user.registered, false, 'пополнение не регистрирует пользователя на сайте');

  const completed = ctx.store.getSession(session.id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.amount, 500);
  assert.equal(completed.completedAt, ctx.clock.now);

  const transactions = ctx.store.listTransactions(USER_ID, 10);
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0].type, 'topup');
  assert.equal(transactions[0].amount, 500);
  assert.equal(transactions[0].balanceAfter, 500);
  assert.equal(transactions[0].sessionId, session.id);

  const repeat = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '500' });
  assert.deepEqual(repeat, { ok: false, reason: 'completed' });
  assert.equal(ctx.store.getUser(USER_ID).balance, 500);
  assert.equal(ctx.store.listTransactions(USER_ID, 10).length, 1);
});

test('пополнения по разным сессиям суммируются', async (t) => {
  const ctx = setup(t);
  async function topup(amount) {
    const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
    assert.equal(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }).ok, true);
    const result = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: String(amount) });
    assert.equal(result.ok, true);
    return result;
  }

  assert.equal((await topup(100)).balance, 100);
  assert.equal((await topup(250)).balance, 350);
  ctx.clock.advance(1000);
  assert.equal((await topup('1 000')).balance, 1350);

  const history = ctx.store.listTransactions(USER_ID, 10);
  assert.deepEqual(
    history.map((item) => [item.amount, item.balanceAfter]),
    [
      [1000, 1350],
      [250, 350],
      [100, 100],
    ],
  );
});

test('сумма до подтверждения кода не принимается', (t) => {
  const ctx = setup(t);
  const { session } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });
  const result = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '100' });
  assert.deepEqual(result, { ok: false, reason: 'not_verified' });
  assert.equal(ctx.store.getUser(USER_ID), null);
  assert.equal(ctx.store.getSession(session.id).status, 'awaiting_code');
});

test('некорректная сумма не закрывает сессию — можно повторить', (t) => {
  const ctx = setup(t, { maxTopup: 1_000_000_000 });
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });
  assert.equal(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }).ok, true);

  for (const bad of ['0', '-10', '1.5', 'abc', '', '1000000001', '99999999999999999999']) {
    const result = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: bad });
    assert.deepEqual(result, { ok: false, reason: 'invalid_amount' }, `сумма "${bad}"`);
  }
  assert.equal(ctx.store.getSession(session.id).status, 'awaiting_amount');
  assert.equal(ctx.store.getUser(USER_ID), null);

  const ok = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '1 000' });
  assert.equal(ok.ok, true);
  assert.equal(ok.amount, 1000);
  assert.equal(ok.balance, 1000);
});

test('чужой пользователь не может подтвердить код или пополнить сессию', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });

  assert.deepEqual(
    ctx.dlc.verifyCode({ sessionId: session.id, userId: OTHER_USER_ID, rawCode: code }),
    { ok: false, reason: 'not_found' },
  );
  assert.equal(ctx.store.getSession(session.id).attempts, 0, 'чужая попытка не тратит попытки владельца');
  assert.equal(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }).ok, true);

  assert.deepEqual(
    ctx.dlc.applyTopup({ sessionId: session.id, userId: OTHER_USER_ID, rawAmount: '100' }),
    { ok: false, reason: 'not_found' },
  );
  assert.equal(ctx.store.getUser(USER_ID), null, 'чужое пополнение не создаёт пользователя и не меняет баланс');
  assert.equal(ctx.store.getSession(session.id).status, 'awaiting_amount');

  assert.deepEqual(ctx.dlc.verifyCode({ sessionId: 'missing', userId: USER_ID, rawCode: code }), {
    ok: false,
    reason: 'not_found',
  });
});

test('срок действия кода истекает и до ввода, и до ввода суммы', (t) => {
  const ctx = setup(t, { codeTtlSeconds: 600 });
  const first = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });
  ctx.clock.advance(599_999);
  assert.equal(ctx.dlc.verifyCode({ sessionId: first.session.id, userId: USER_ID, rawCode: first.code }).ok, true);

  ctx.clock.advance(1);
  assert.deepEqual(ctx.dlc.verifyCode({ sessionId: first.session.id, userId: USER_ID, rawCode: first.code }), {
    ok: false,
    reason: 'expired',
  });
  assert.equal(ctx.store.getSession(first.session.id).status, 'expired');

  const second = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  assert.equal(ctx.dlc.verifyCode({ sessionId: second.session.id, userId: USER_ID, rawCode: second.code }).ok, true);
  ctx.clock.advance(600_001);
  assert.deepEqual(ctx.dlc.applyTopup({ sessionId: second.session.id, userId: USER_ID, rawAmount: '100' }), {
    ok: false,
    reason: 'expired',
  });
  assert.equal(ctx.store.getSession(second.session.id).status, 'expired');
  assert.equal(ctx.store.getUser(USER_ID), null);
});

test('новая сессия закрывает предыдущую активную', (t) => {
  const ctx = setup(t);
  const first = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  const second = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  assert.equal(ctx.store.getSession(first.session.id).status, 'expired');
  assert.equal(ctx.store.getSession(second.session.id).status, 'awaiting_code');

  const active = ctx.dlc.getActiveSiteCode(USER_ID);
  assert.equal(active.code, second.code);
});

test('глобальное выключение блокирует проверку кода и пополнение', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  ctx.store.setEnabled(false, OWNER_ID);

  assert.deepEqual(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }), {
    ok: false,
    reason: 'disabled',
  });
  assert.equal(ctx.store.getSession(session.id).attempts, 0);
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID), null);

  ctx.store.setEnabled(true, OWNER_ID);
  assert.equal(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }).ok, true);

  ctx.store.setEnabled(false, OWNER_ID);
  assert.deepEqual(ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '500' }), {
    ok: false,
    reason: 'disabled',
  });
  assert.equal(ctx.store.getSession(session.id).status, 'awaiting_amount');
  ctx.store.setEnabled(true, OWNER_ID);
  const done = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '500' });
  assert.equal(done.ok, true);
  assert.equal(done.balance, 500);
});

test('бан закрывает сессии и запрещает проверку, пополнение и выдачу кода сайту', (t) => {
  const ctx = setup(t);
  const verified = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  assert.equal(ctx.dlc.verifyCode({ sessionId: verified.session.id, userId: USER_ID, rawCode: verified.code }).ok, true);
  assert.ok(ctx.dlc.getActiveSiteCode(USER_ID) === null, 'подтверждённый код больше не активен');

  const active = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  assert.equal(ctx.store.getSession(verified.session.id).status, 'expired');
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID).code, active.code);

  ctx.store.banUser(USER_ID, OWNER_ID, 'нарушение правил');
  assert.equal(ctx.store.getSession(active.session.id).status, 'expired');

  for (const session of [verified, active]) {
    assert.deepEqual(ctx.dlc.verifyCode({ sessionId: session.session.id, userId: USER_ID, rawCode: session.code }), {
      ok: false,
      reason: 'banned',
    });
    assert.deepEqual(ctx.dlc.applyTopup({ sessionId: session.session.id, userId: USER_ID, rawAmount: '100' }), {
      ok: false,
      reason: 'banned',
    });
  }
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID), null);
  assert.equal(ctx.store.getUser(USER_ID), null);

  ctx.store.unbanUser(USER_ID, OWNER_ID);
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID), null);
  assert.deepEqual(ctx.dlc.verifyCode({ sessionId: active.session.id, userId: USER_ID, rawCode: active.code }), {
    ok: false,
    reason: 'expired',
  });

  const fresh = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  assert.equal(ctx.dlc.verifyCode({ sessionId: fresh.session.id, userId: USER_ID, rawCode: fresh.code }).ok, true);
  const done = ctx.dlc.applyTopup({ sessionId: fresh.session.id, userId: USER_ID, rawAmount: '100' });
  assert.equal(done.ok, true);
  assert.equal(done.balance, 100);
});

test('getActiveSiteCode отдаёт только активный site-код и ничего для dm', (t) => {
  const ctx = setup(t);
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID), null);

  const dm = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID), null, 'dm-код не показывается на сайте');

  const site = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  const active = ctx.dlc.getActiveSiteCode(USER_ID);
  assert.equal(active.code, site.code);
  assert.notEqual(active.code, dm.code);
  assert.equal(active.createdAt, ctx.clock.now);
  assert.equal(active.expiresAt, ctx.clock.now + 600_000);
  assert.equal(active.ttlSeconds, 600);
  assert.equal(active.attemptsLeft, 5);

  ctx.dlc.verifyCode({ sessionId: site.session.id, userId: USER_ID, rawCode: 'Wrong123' });
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID).attemptsLeft, 4);

  assert.equal(ctx.dlc.getActiveSiteCode(OTHER_USER_ID), null);

  ctx.clock.advance(600_000);
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID), null);
  assert.equal(ctx.store.getSession(site.session.id).status, 'expired');
});

test('после подтверждения кода сайт больше не показывает код', (t) => {
  const ctx = setup(t);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'site' });
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID).code, code);
  assert.equal(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }).ok, true);
  assert.equal(ctx.dlc.getActiveSiteCode(USER_ID), null);
});

test('лимит баланса не даёт завершить пополнение, сессия остаётся активной', (t) => {
  const ctx = setup(t);
  ctx.store.ensureUser(USER_ID);
  ctx.db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(MAX_BALANCE - 10, USER_ID);

  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });
  assert.equal(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }).ok, true);

  const tooMuch = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '11' });
  assert.deepEqual(tooMuch, { ok: false, reason: 'balance_limit' });
  assert.equal(ctx.store.getUser(USER_ID).balance, MAX_BALANCE - 10);
  assert.equal(ctx.store.getSession(session.id).status, 'awaiting_amount');
  assert.equal(ctx.store.listTransactions(USER_ID, 10).length, 0);

  const exact = ctx.dlc.applyTopup({ sessionId: session.id, userId: USER_ID, rawAmount: '10' });
  assert.equal(exact.ok, true);
  assert.equal(exact.balance, MAX_BALANCE);
});

test('сессия, созданная при выключенном сервисе, не работает до включения', (t) => {
  const ctx = setup(t);
  ctx.store.setEnabled(false, OWNER_ID);
  const { session, code } = ctx.dlc.createSession({ userId: USER_ID, mode: 'dm' });
  assert.deepEqual(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }), {
    ok: false,
    reason: 'disabled',
  });
  ctx.store.setEnabled(true, OWNER_ID);
  assert.equal(ctx.dlc.verifyCode({ sessionId: session.id, userId: USER_ID, rawCode: code }).ok, true);
});
