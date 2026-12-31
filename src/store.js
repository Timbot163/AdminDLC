import { MAX_BALANCE } from './constants.js';

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    globalName: row.global_name,
    avatar: row.avatar,
    balance: row.balance,
    registeredAt: row.registered_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    registered: Boolean(row.registered_at),
  };
}

function mapSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    mode: row.mode,
    codeHash: row.code_hash,
    codeEnc: row.code_enc,
    status: row.status,
    attempts: row.attempts,
    amount: row.amount,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    verifiedAt: row.verified_at,
    completedAt: row.completed_at,
  };
}

function mapTransaction(row) {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    amount: row.amount,
    balanceAfter: row.balance_after,
    sessionId: row.session_id,
    createdAt: row.created_at,
  };
}

function mapBan(row) {
  if (!row) return null;
  return {
    userId: row.user_id,
    bannedBy: row.banned_by,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

/**
 * Единый слой доступа к данным. Здесь же лежат транзакции,
 * чтобы баланс, статус сессии и история пополнений менялись атомарно.
 */
export function createStore(db, { now = () => Date.now() } = {}) {
  db.prepare(
    `INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('admindlc_enabled', '1', ?)`,
  ).run(now());

  const stmts = {
    getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    setSetting: db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ),
    getBan: db.prepare('SELECT * FROM banned_users WHERE user_id = ?'),
    insertBan: db.prepare(
      `INSERT INTO banned_users (user_id, banned_by, reason, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         banned_by = excluded.banned_by,
         reason = excluded.reason,
         created_at = excluded.created_at`,
    ),
    deleteBan: db.prepare('DELETE FROM banned_users WHERE user_id = ?'),
    listBans: db.prepare('SELECT * FROM banned_users ORDER BY created_at DESC LIMIT ?'),
    expireActiveSessions: db.prepare(
      `UPDATE dlc_sessions SET status = 'expired'
       WHERE user_id = ? AND status IN ('awaiting_code', 'awaiting_amount')`,
    ),
    getUser: db.prepare('SELECT * FROM users WHERE id = ?'),
    ensureUser: db.prepare(
      `INSERT INTO users (id, created_at, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ),
    upsertProfile: db.prepare(
      `INSERT INTO users (id, username, global_name, avatar, balance, registered_at, created_at, updated_at)
       VALUES (@id, @username, @globalName, @avatar, 0, @registeredAt, @now, @now)
       ON CONFLICT(id) DO UPDATE SET
         username = excluded.username,
         global_name = excluded.global_name,
         avatar = excluded.avatar,
         registered_at = COALESCE(users.registered_at, excluded.registered_at),
         updated_at = excluded.updated_at`,
    ),
    insertSession: db.prepare(
      `INSERT INTO dlc_sessions
         (id, user_id, mode, code_hash, code_enc, status, attempts, created_at, expires_at)
       VALUES (@id, @userId, @mode, @codeHash, @codeEnc, 'awaiting_code', 0, @createdAt, @expiresAt)`,
    ),
    getSession: db.prepare('SELECT * FROM dlc_sessions WHERE id = ?'),
    expireSession: db.prepare(
      `UPDATE dlc_sessions SET status = 'expired'
       WHERE id = ? AND status IN ('awaiting_code', 'awaiting_amount')`,
    ),
    updateAttempt: db.prepare(
      `UPDATE dlc_sessions SET attempts = ?, status = ?
       WHERE id = ? AND status = 'awaiting_code'`,
    ),
    markVerified: db.prepare(
      `UPDATE dlc_sessions SET status = 'awaiting_amount', verified_at = ?
       WHERE id = ? AND status = 'awaiting_code'`,
    ),
    getActiveSiteSession: db.prepare(
      `SELECT * FROM dlc_sessions
       WHERE user_id = ? AND mode = 'site' AND status = 'awaiting_code'
       ORDER BY created_at DESC LIMIT 1`,
    ),
    completeSession: db.prepare(
      `UPDATE dlc_sessions SET status = 'completed', amount = ?, completed_at = ?
       WHERE id = ? AND user_id = ? AND status = 'awaiting_amount'`,
    ),
    addBalance: db.prepare('UPDATE users SET balance = ?, updated_at = ? WHERE id = ?'),
    insertTransaction: db.prepare(
      `INSERT INTO transactions (user_id, type, amount, balance_after, session_id, created_at)
       VALUES (?, 'topup', ?, ?, ?, ?)`,
    ),
    listTransactions: db.prepare(
      'SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    ),
    insertAudit: db.prepare(
      'INSERT INTO audit_log (actor_id, action, target_id, details, created_at) VALUES (?, ?, ?, ?, ?)',
    ),
    cleanupOAuthStates: db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?'),
    insertOAuthState: db.prepare(
      'INSERT INTO oauth_states (state_hash, created_at, expires_at) VALUES (?, ?, ?)',
    ),
    getOAuthState: db.prepare('SELECT * FROM oauth_states WHERE state_hash = ?'),
    deleteOAuthState: db.prepare('DELETE FROM oauth_states WHERE state_hash = ?'),
    cleanupLoginTickets: db.prepare(
      'DELETE FROM login_tickets WHERE expires_at <= ? OR used_at IS NOT NULL',
    ),
    insertLoginTicket: db.prepare(
      'INSERT INTO login_tickets (ticket_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ),
    getLoginTicket: db.prepare('SELECT * FROM login_tickets WHERE ticket_hash = ?'),
    useLoginTicket: db.prepare('UPDATE login_tickets SET used_at = ? WHERE ticket_hash = ?'),
    cleanupWebSessions: db.prepare('DELETE FROM web_sessions WHERE expires_at <= ?'),
    insertWebSession: db.prepare(
      'INSERT INTO web_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ),
    getWebSession: db.prepare('SELECT * FROM web_sessions WHERE token_hash = ?'),
    deleteWebSession: db.prepare('DELETE FROM web_sessions WHERE token_hash = ?'),
  };

  function rawAudit(actorId, action, targetId, details, timestamp) {
    stmts.insertAudit.run(
      actorId ?? null,
      action,
      targetId ?? null,
      details === undefined || details === null ? null : JSON.stringify(details),
      timestamp,
    );
  }

  const txSetEnabled = db.transaction((enabled, actorId) => {
    const timestamp = now();
    stmts.setSetting.run('admindlc_enabled', enabled ? '1' : '0', timestamp);
    rawAudit(actorId, enabled ? 'admindlc_enabled' : 'admindlc_disabled', null, null, timestamp);
    return enabled;
  });

  const txBan = db.transaction((userId, actorId, reason) => {
    const timestamp = now();
    const wasBanned = Boolean(stmts.getBan.get(userId));
    stmts.insertBan.run(userId, actorId, reason || null, timestamp);
    stmts.expireActiveSessions.run(userId);
    rawAudit(actorId, 'user_banned', userId, { reason: reason || null, wasBanned }, timestamp);
    return { wasBanned };
  });

  const txUnban = db.transaction((userId, actorId) => {
    const timestamp = now();
    const wasBanned = Boolean(stmts.getBan.get(userId));
    if (wasBanned) stmts.deleteBan.run(userId);
    rawAudit(actorId, 'user_unbanned', userId, { wasBanned }, timestamp);
    return { wasBanned };
  });

  const txUpsertProfile = db.transaction((profile, { register = false } = {}) => {
    const timestamp = now();
    stmts.upsertProfile.run({
      id: profile.id,
      username: profile.username ?? null,
      globalName: profile.globalName ?? null,
      avatar: profile.avatar ?? null,
      registeredAt: register ? timestamp : null,
      now: timestamp,
    });
    return mapUser(stmts.getUser.get(profile.id));
  });

  const txCreateSession = db.transaction((session) => {
    const timestamp = now();
    stmts.expireActiveSessions.run(session.userId);
    stmts.insertSession.run({
      id: session.id,
      userId: session.userId,
      mode: session.mode,
      codeHash: session.codeHash,
      codeEnc: session.codeEnc ?? null,
      createdAt: timestamp,
      expiresAt: session.expiresAt,
    });
    return mapSession(stmts.getSession.get(session.id));
  });

  const txRegisterWrongAttempt = db.transaction((sessionId, maxAttempts) => {
    const row = stmts.getSession.get(sessionId);
    if (!row || row.status !== 'awaiting_code') return mapSession(row);
    const attempts = row.attempts + 1;
    const status = attempts >= maxAttempts ? 'locked' : 'awaiting_code';
    stmts.updateAttempt.run(attempts, status, sessionId);
    return mapSession(stmts.getSession.get(sessionId));
  });

  const txMarkVerified = db.transaction((sessionId) => {
    stmts.markVerified.run(now(), sessionId);
    return mapSession(stmts.getSession.get(sessionId));
  });

  const txCompleteTopup = db.transaction(({ sessionId, userId, amount, maxBalance = MAX_BALANCE }) => {
    const timestamp = now();
    const session = mapSession(stmts.getSession.get(sessionId));
    if (!session || session.userId !== userId) return { ok: false, reason: 'not_found' };
    if (session.expiresAt <= timestamp) return { ok: false, reason: 'expired' };
    if (session.status !== 'awaiting_amount') return { ok: false, reason: 'wrong_state' };

    stmts.ensureUser.run(userId, timestamp, timestamp);
    const user = stmts.getUser.get(userId);
    if (user.balance + amount > maxBalance) return { ok: false, reason: 'balance_limit' };

    const newBalance = user.balance + amount;
    const changed = stmts.completeSession.run(amount, timestamp, sessionId, userId);
    if (changed.changes !== 1) throw new Error('Не удалось завершить сессию пополнения');

    stmts.addBalance.run(newBalance, timestamp, userId);
    const inserted = stmts.insertTransaction.run(userId, amount, newBalance, sessionId, timestamp);
    rawAudit(userId, 'credits_topup', userId, { amount, balanceAfter: newBalance, mode: session.mode }, timestamp);

    return {
      ok: true,
      amount,
      balance: newBalance,
      transactionId: Number(inserted.lastInsertRowid),
      mode: session.mode,
    };
  });

  const txConsumeOAuthState = db.transaction((stateHash) => {
    const row = stmts.getOAuthState.get(stateHash);
    stmts.deleteOAuthState.run(stateHash);
    return Boolean(row && row.expires_at > now());
  });

  const txConsumeLoginTicket = db.transaction((ticketHash) => {
    const timestamp = now();
    const row = stmts.getLoginTicket.get(ticketHash);
    if (!row || row.used_at || row.expires_at <= timestamp) return null;
    stmts.useLoginTicket.run(timestamp, ticketHash);
    return row.user_id;
  });

  const txCreateWebSession = db.transaction((tokenHash, userId, ttlMs) => {
    const timestamp = now();
    stmts.cleanupWebSessions.run(timestamp);
    const expiresAt = timestamp + ttlMs;
    stmts.insertWebSession.run(tokenHash, userId, timestamp, expiresAt);
    return expiresAt;
  });

  const txPurgeExpired = db.transaction(() => {
    const timestamp = now();
    stmts.cleanupOAuthStates.run(timestamp);
    stmts.cleanupLoginTickets.run(timestamp);
    stmts.cleanupWebSessions.run(timestamp);
    db.prepare(
      `UPDATE dlc_sessions SET status = 'expired'
       WHERE status IN ('awaiting_code', 'awaiting_amount') AND expires_at <= ?`,
    ).run(timestamp);
  });

  return {
    // --- Настройки и доступ ---
    isEnabled() {
      return stmts.getSetting.get('admindlc_enabled')?.value !== '0';
    },

    setEnabled(enabled, actorId) {
      return txSetEnabled(Boolean(enabled), actorId);
    },

    getBan(userId) {
      return mapBan(stmts.getBan.get(userId));
    },

    isBanned(userId) {
      return Boolean(stmts.getBan.get(userId));
    },

    listBans(limit = 100) {
      return stmts.listBans.all(Math.max(1, Math.min(500, Number(limit) || 100))).map(mapBan);
    },

    banUser(userId, actorId, reason = null) {
      return txBan(userId, actorId, reason);
    },

    unbanUser(userId, actorId) {
      return txUnban(userId, actorId);
    },

    // --- Пользователи ---
    ensureUser(userId) {
      const timestamp = now();
      stmts.ensureUser.run(userId, timestamp, timestamp);
      return mapUser(stmts.getUser.get(userId));
    },

    getUser(userId) {
      return mapUser(stmts.getUser.get(userId));
    },

    upsertProfile(profile, options = {}) {
      return txUpsertProfile(profile, options);
    },

    // --- Сессии AdminDLC ---
    createSession(session) {
      return txCreateSession(session);
    },

    getSession(sessionId) {
      return mapSession(stmts.getSession.get(sessionId));
    },

    expireSession(sessionId) {
      stmts.expireSession.run(sessionId);
      return mapSession(stmts.getSession.get(sessionId));
    },

    recordWrongAttempt(sessionId, maxAttempts) {
      return txRegisterWrongAttempt(sessionId, maxAttempts);
    },

    markCodeVerified(sessionId) {
      return txMarkVerified(sessionId);
    },

    getActiveSiteSession(userId) {
      return mapSession(stmts.getActiveSiteSession.get(userId));
    },

    completeTopup(payload) {
      return txCompleteTopup(payload);
    },

    listTransactions(userId, limit = 10) {
      const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
      return stmts.listTransactions.all(userId, safeLimit).map(mapTransaction);
    },

    // --- Веб-сессии и OAuth ---
    createOAuthState(stateHash, ttlMs) {
      const timestamp = now();
      stmts.cleanupOAuthStates.run(timestamp);
      stmts.insertOAuthState.run(stateHash, timestamp, timestamp + ttlMs);
    },

    consumeOAuthState(stateHash) {
      return txConsumeOAuthState(stateHash);
    },

    createLoginTicket(ticketHash, userId, ttlMs) {
      const timestamp = now();
      stmts.cleanupLoginTickets.run(timestamp);
      stmts.insertLoginTicket.run(ticketHash, userId, timestamp, timestamp + ttlMs);
    },

    consumeLoginTicket(ticketHash) {
      return txConsumeLoginTicket(ticketHash);
    },

    createWebSession(tokenHash, userId, ttlMs) {
      return txCreateWebSession(tokenHash, userId, ttlMs);
    },

    getWebSession(tokenHash) {
      const row = stmts.getWebSession.get(tokenHash);
      if (!row) return null;
      const timestamp = now();
      if (row.expires_at <= timestamp) {
        stmts.deleteWebSession.run(tokenHash);
        return null;
      }
      return { tokenHash: row.token_hash, userId: row.user_id, createdAt: row.created_at, expiresAt: row.expires_at };
    },

    deleteWebSession(tokenHash) {
      return stmts.deleteWebSession.run(tokenHash).changes > 0;
    },

    // --- Служебное ---
    audit(actorId, action, targetId = null, details = null) {
      rawAudit(actorId, action, targetId, details, now());
    },

    purgeExpired() {
      txPurgeExpired();
    },
  };
}
