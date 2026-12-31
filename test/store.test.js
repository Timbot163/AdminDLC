import assert from 'node:assert/strict';
import test from 'node:test';

import { createTestContext, OWNER_ID, USER_ID } from './helpers.js';

function setup(t) {
  const ctx = createTestContext();
  t.after(() => ctx.close());
  return ctx;
}

function auditActions(ctx, targetId = undefined) {
  const rows =
    targetId === undefined
      ? ctx.db.prepare('SELECT action FROM audit_log ORDER BY id').all()
      : ctx.db.prepare('SELECT action FROM audit_log WHERE target_id = ? ORDER BY id').all(targetId);
  return rows.map((row) => row.action);
}

test('глобальный переключатель по умолчанию включён и меняется владельцем', (t) => {
  const { store } = setup(t);
  assert.equal(store.isEnabled(), true);

  assert.equal(store.setEnabled(false, OWNER_ID), false);
  assert.equal(store.isEnabled(), false);
  assert.equal(store.setEnabled(true, OWNER_ID), true);
  assert.equal(store.isEnabled(), true);
  assert.equal(store.setEnabled(false, OWNER_ID), false);
  assert.equal(store.isEnabled(), false);
});

test('журнал аудита фиксирует включение и выключение', (t) => {
  const ctx = setup(t);
  ctx.store.setEnabled(false, OWNER_ID);
  ctx.store.setEnabled(true, OWNER_ID);
  const rows = ctx.db.prepare('SELECT actor_id, action FROM audit_log ORDER BY id').all();
  assert.deepEqual(
    rows.map((row) => [row.actor_id, row.action]),
    [
      [OWNER_ID, 'admindlc_disabled'],
      [OWNER_ID, 'admindlc_enabled'],
    ],
  );
});

test('бан и разбан идемпотентны и пишутся в аудит', (t) => {
  const ctx = setup(t);
  const { store, clock } = ctx;
  assert.equal(store.isBanned(USER_ID), false);
  assert.equal(store.getBan(USER_ID), null);

  assert.deepEqual(store.banUser(USER_ID, OWNER_ID, 'спам'), { wasBanned: false });
  assert.equal(store.isBanned(USER_ID), true);
  assert.deepEqual(store.getBan(USER_ID), {
    userId: USER_ID,
    bannedBy: OWNER_ID,
    reason: 'спам',
    createdAt: clock.now,
  });

  clock.advance(1000);
  assert.deepEqual(store.banUser(USER_ID, OWNER_ID, 'новая причина'), { wasBanned: true });
  assert.equal(store.getBan(USER_ID).reason, 'новая причина');
  assert.equal(store.getBan(USER_ID).createdAt, clock.now);

  assert.equal(store.listBans().length, 1);
  assert.equal(store.listBans(0).length, 1);

  assert.deepEqual(store.unbanUser(USER_ID, OWNER_ID), { wasBanned: true });
  assert.equal(store.isBanned(USER_ID), false);
  assert.deepEqual(store.unbanUser(USER_ID, OWNER_ID), { wasBanned: false });

  assert.deepEqual(auditActions(ctx, USER_ID), [
    'user_banned',
    'user_banned',
    'user_unbanned',
    'user_unbanned',
  ]);
});

test('профиль: регистрация только по OAuth и не сбрасывается при обновлении', (t) => {
  const { store, db, clock } = setup(t);
  assert.equal(store.getUser(USER_ID), null);

  const guest = store.upsertProfile({ id: USER_ID, username: 'guest', globalName: null, avatar: null });
  assert.equal(guest.username, 'guest');
  assert.equal(guest.registered, false);
  assert.equal(guest.balance, 0);
  assert.equal(store.getUser(USER_ID).createdAt, clock.now);

  clock.advance(5000);
  const registered = store.upsertProfile(
    { id: USER_ID, username: 'neo', globalName: 'Neo', avatar: 'hash1' },
    { register: true },
  );
  assert.equal(registered.registered, true);
  assert.equal(registered.registeredAt, clock.now);
  assert.equal(registered.globalName, 'Neo');
  assert.equal(registered.avatar, 'hash1');

  db.prepare('UPDATE users SET balance = 777 WHERE id = ?').run(USER_ID);
  clock.advance(5000);
  const updated = store.upsertProfile(
    { id: USER_ID, username: 'neo2', globalName: 'Neo Two', avatar: 'hash2' },
    { register: true },
  );
  assert.equal(updated.username, 'neo2');
  assert.equal(updated.globalName, 'Neo Two');
  assert.equal(updated.avatar, 'hash2');
  assert.equal(updated.balance, 777, 'обновление профиля не трогает баланс');
  assert.equal(updated.registeredAt, clock.now - 5000, 'дата регистрации сохраняется');
  assert.equal(updated.createdAt, clock.now - 10_000);
  assert.equal(updated.updatedAt, clock.now);
});

test('ensureUser создаёт пользователя один раз и не перезаписывает данные', (t) => {
  const { store, clock } = setup(t);
  const first = store.ensureUser(USER_ID);
  assert.equal(first.id, USER_ID);
  assert.equal(first.balance, 0);
  assert.equal(first.registered, false);

  store.upsertProfile({ id: USER_ID, username: 'neo', globalName: 'Neo', avatar: null }, { register: true });
  clock.advance(1000);
  const again = store.ensureUser(USER_ID);
  assert.equal(again.username, 'neo');
  assert.equal(again.registered, true);
});

test('OAuth state одноразовый и истекает', (t) => {
  const { store, clock } = setup(t);
  store.createOAuthState('hash-a', 600_000);
  assert.equal(store.consumeOAuthState('hash-a'), true);
  assert.equal(store.consumeOAuthState('hash-a'), false, 'повторное использование запрещено');
  assert.equal(store.consumeOAuthState('unknown'), false);

  store.createOAuthState('hash-b', 1000);
  clock.advance(1000);
  assert.equal(store.consumeOAuthState('hash-b'), false);
  assert.equal(store.consumeOAuthState('hash-b'), false);
});

test('login ticket одноразовый и живёт ограниченное время', (t) => {
  const { store, clock } = setup(t);
  store.createLoginTicket('ticket-hash-1', USER_ID, 120_000);
  assert.equal(store.consumeLoginTicket('ticket-hash-1'), USER_ID);
  assert.equal(store.consumeLoginTicket('ticket-hash-1'), null);

  store.createLoginTicket('ticket-hash-2', USER_ID, 120_000);
  clock.advance(119_999);
  assert.equal(store.consumeLoginTicket('ticket-hash-2'), USER_ID);

  store.createLoginTicket('ticket-hash-3', USER_ID, 120_000);
  clock.advance(120_000);
  assert.equal(store.consumeLoginTicket('ticket-hash-3'), null);
  assert.equal(store.consumeLoginTicket('missing'), null);
});

test('веб-сессия создаётся, проверяется, удаляется и истекает', (t) => {
  const { store, clock } = setup(t);
  const expiresAt = store.createWebSession('session-hash', USER_ID, 30_000);
  assert.equal(expiresAt, clock.now + 30_000);

  const session = store.getWebSession('session-hash');
  assert.equal(session.userId, USER_ID);
  assert.equal(session.createdAt, clock.now);
  assert.equal(session.expiresAt, expiresAt);

  assert.equal(store.getWebSession('unknown'), null);
  clock.advance(29_999);
  assert.ok(store.getWebSession('session-hash'));
  clock.advance(1);
  assert.equal(store.getWebSession('session-hash'), null);
  assert.equal(store.getWebSession('session-hash'), null, 'истёкшая сессия удалена');

  store.createWebSession('session-hash-2', USER_ID, 30_000);
  assert.equal(store.deleteWebSession('session-hash-2'), true);
  assert.equal(store.deleteWebSession('session-hash-2'), false);
  assert.equal(store.getWebSession('session-hash-2'), null);
});

test('purgeExpired чистит истёкшие состояние OAuth, тикеты, сессии и DLC-сессии', (t) => {
  const { store, db, clock } = setup(t);
  store.createOAuthState('old-state', 1000);
  store.createLoginTicket('old-ticket', USER_ID, 1000);
  store.createWebSession('old-session', USER_ID, 1000);
  store.createWebSession('fresh-session', USER_ID, 60_000);
  store.createSession({
    id: 'old-dlc',
    userId: USER_ID,
    mode: 'dm',
    codeHash: 'hash',
    codeEnc: null,
    expiresAt: clock.now + 1000,
  });
  store.createOAuthState('fresh-state', 60_000);

  clock.advance(2000);
  store.purgeExpired();

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM oauth_states').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM login_tickets').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM web_sessions').get().n, 1);
  assert.equal(store.getWebSession('fresh-session').userId, USER_ID);
  assert.equal(store.getSession('old-dlc').status, 'expired');
});

test('listTransactions для нового пользователя пуст', (t) => {
  const { store } = setup(t);
  assert.deepEqual(store.listTransactions(USER_ID), []);
});
