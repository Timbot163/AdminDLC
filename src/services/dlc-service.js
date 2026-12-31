import crypto from 'node:crypto';

import { CODE_LENGTH } from '../constants.js';
import { normalizeCode, parseCredits } from '../security.js';

/**
 * Бизнес-логика пополнения: создание сессии, проверка кода, начисление кредитов.
 * Не зависит от Discord и HTTP — поэтому её легко тестировать.
 */
export function createDlcService({
  store,
  codeCrypto,
  codeTtlSeconds,
  maxCodeAttempts,
  maxTopup,
  now = () => Date.now(),
  logger = null,
}) {
  function createSession({ userId, mode }) {
    const id = crypto.randomUUID();
    const code = codeCrypto.generateCode();
    const expiresAt = now() + codeTtlSeconds * 1000;
    const session = store.createSession({
      id,
      userId,
      mode,
      codeHash: codeCrypto.hashCode(id, code),
      codeEnc: mode === 'site' ? codeCrypto.encryptCode(id, code) : null,
      expiresAt,
    });
    store.audit(userId, 'dlc_session_created', userId, { sessionId: id, mode });
    return { session, code };
  }

  function checkSession(session, userId) {
    if (!session || session.userId !== userId) return { ok: false, reason: 'not_found' };
    if (session.status === 'completed') return { ok: false, reason: 'completed' };
    if (session.status === 'locked') return { ok: false, reason: 'locked', attemptsLeft: 0 };
    if (session.status === 'expired') return { ok: false, reason: 'expired' };
    if (session.expiresAt <= now()) {
      store.expireSession(session.id);
      return { ok: false, reason: 'expired' };
    }
    return { ok: true };
  }

  function verifyCode({ sessionId, userId, rawCode }) {
    if (!store.isEnabled()) return { ok: false, reason: 'disabled' };
    if (store.isBanned(userId)) return { ok: false, reason: 'banned' };

    const session = store.getSession(sessionId);
    const basic = checkSession(session, userId);
    if (!basic.ok) return basic;

    if (session.status === 'awaiting_amount') {
      return { ok: false, reason: 'already_verified' };
    }
    if (session.status !== 'awaiting_code') return { ok: false, reason: 'wrong_state' };

    const code = normalizeCode(rawCode);
    const valid =
      code.length === CODE_LENGTH && codeCrypto.verifyHash(sessionId, code, session.codeHash);

    if (!valid) {
      const updated = store.recordWrongAttempt(sessionId, maxCodeAttempts);
      if (updated.status === 'locked') {
        return { ok: false, reason: 'locked', attemptsLeft: 0 };
      }
      return {
        ok: false,
        reason: 'wrong_code',
        attemptsLeft: Math.max(0, maxCodeAttempts - updated.attempts),
      };
    }

    const verified = store.markCodeVerified(sessionId);
    return { ok: true, session: verified, attemptsLeft: null };
  }

  function applyTopup({ sessionId, userId, rawAmount }) {
    if (!store.isEnabled()) return { ok: false, reason: 'disabled' };
    if (store.isBanned(userId)) return { ok: false, reason: 'banned' };

    const session = store.getSession(sessionId);
    const basic = checkSession(session, userId);
    if (!basic.ok) return basic;

    if (session.status === 'awaiting_code') return { ok: false, reason: 'not_verified' };
    if (session.status !== 'awaiting_amount') return { ok: false, reason: 'wrong_state' };

    const parsed = parseCredits(rawAmount, maxTopup);
    if (!parsed.ok) return { ok: false, reason: 'invalid_amount' };

    return store.completeTopup({ sessionId, userId, amount: parsed.amount });
  }

  /** Активный код, который сайт показывает владельцу аккаунта. */
  function getActiveSiteCode(userId) {
    if (!store.isEnabled() || store.isBanned(userId)) return null;

    const session = store.getActiveSiteSession(userId);
    if (!session) return null;
    if (session.expiresAt <= now()) {
      store.expireSession(session.id);
      return null;
    }
    if (!session.codeEnc) return null;

    try {
      const code = codeCrypto.decryptCode(session.id, session.codeEnc);
      return {
        code,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        ttlSeconds: codeTtlSeconds,
        attemptsLeft: Math.max(0, maxCodeAttempts - session.attempts),
      };
    } catch (error) {
      logger?.error('Не удалось расшифровать код для сайта', { error: error.message });
      return null;
    }
  }

  return {
    createSession,
    verifyCode,
    applyTopup,
    getActiveSiteCode,
  };
}
