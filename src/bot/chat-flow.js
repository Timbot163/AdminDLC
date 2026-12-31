import { MSG, balanceLimit, invalidAmount, topupSuccess } from './messages.js';

/**
 * Диалог «код → сумма» прямо в чате, без кнопок и модальных окон.
 *
 * Состояние ожидания привязано к паре «канал + автор команды»:
 * сообщения других пользователей и сообщения в других каналах игнорируются,
 * поэтому ответ принимается только от того, кто выполнил команду.
 * Сессия и все проверки кода/суммы по-прежнему живут в dlc-сервисе и SQLite.
 */
export function createChatFlow({ dlc, maxTopup, now = () => Date.now(), logger = null }) {
  /** @type {Map<string, { channelId: string, userId: string, sessionId: string, mode: string, stage: 'code'|'amount', expiresAt: number }>} */
  const pending = new Map();

  const keyOf = (channelId, userId) => `${channelId}:${userId}`;

  function setPending({ channelId, userId, sessionId, mode, expiresAt }) {
    if (!channelId) return;
    pending.set(keyOf(channelId, userId), {
      channelId,
      userId,
      sessionId,
      mode,
      stage: 'code',
      expiresAt,
    });
  }

  /** Убирает все ожидания, привязанные к одной сессии (например, в канале и в ЛС). */
  function deleteSession(sessionId) {
    for (const [key, entry] of pending) {
      if (entry.sessionId === sessionId) pending.delete(key);
    }
  }

  function setStageForSession(sessionId, stage) {
    for (const entry of pending.values()) {
      if (entry.sessionId === sessionId) entry.stage = stage;
    }
  }

  /** Отменяет незавершённый диалог пользователя в канале и возвращает его (чтобы погасить старую сессию). */
  function cancelPending(channelId, userId) {
    const key = keyOf(channelId, userId);
    const entry = pending.get(key) ?? null;
    if (entry) deleteSession(entry.sessionId);
    return entry;
  }

  /** Отменяет все незавершённые диалоги пользователя (в любых каналах) и возвращает уникальные сессии. */
  function cancelPendingForUser(userId) {
    const removed = [];
    const seen = new Set();
    for (const [key, entry] of pending) {
      if (entry.userId !== userId) continue;
      pending.delete(key);
      if (!seen.has(entry.sessionId)) {
        seen.add(entry.sessionId);
        removed.push(entry);
      }
    }
    return removed;
  }

  function sweep() {
    const timestamp = now();
    let removed = 0;
    for (const [key, entry] of pending) {
      if (entry.expiresAt <= timestamp) {
        pending.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  function codeFailure(entry, key, result) {
    switch (result.reason) {
      case 'wrong_code':
        return { text: `${MSG.wrongCode}\nОсталось попыток: ${result.attemptsLeft ?? 0}.` };
      case 'already_verified':
        setStageForSession(entry.sessionId, 'amount');
        return { text: MSG.codeCorrect };
      case 'locked':
        deleteSession(entry.sessionId);
        return { text: MSG.locked };
      case 'expired':
        deleteSession(entry.sessionId);
        return { text: MSG.expired };
      case 'disabled':
        deleteSession(entry.sessionId);
        return { text: MSG.disabled };
      case 'banned':
        deleteSession(entry.sessionId);
        return { text: MSG.banned };
      default:
        deleteSession(entry.sessionId);
        return { text: MSG.sessionNotFound };
    }
  }

  function handleCode(entry, key, rawCode) {
    const result = dlc.verifyCode({ sessionId: entry.sessionId, userId: entry.userId, rawCode });
    if (result.ok) {
      setStageForSession(entry.sessionId, 'amount');
      return { kind: 'code_ok', text: MSG.codeCorrect };
    }
    return { kind: 'code_failed', ...codeFailure(entry, key, result) };
  }

  function amountFailure(entry, key, result) {
    switch (result.reason) {
      case 'invalid_amount':
        return { text: invalidAmount(maxTopup) };
      case 'balance_limit':
        return { text: balanceLimit() };
      case 'not_verified':
        setStageForSession(entry.sessionId, 'code');
        return { text: MSG.notVerified };
      case 'expired':
        deleteSession(entry.sessionId);
        return { text: MSG.expired };
      case 'disabled':
        deleteSession(entry.sessionId);
        return { text: MSG.disabled };
      case 'banned':
        deleteSession(entry.sessionId);
        return { text: MSG.banned };
      default:
        deleteSession(entry.sessionId);
        return { text: MSG.sessionNotFound };
    }
  }

  function handleAmount(entry, key, rawAmount) {
    const result = dlc.applyTopup({ sessionId: entry.sessionId, userId: entry.userId, rawAmount });
    if (result.ok) {
      deleteSession(entry.sessionId);
      const topup = {
        amount: result.amount,
        balance: result.balance,
        mode: result.mode ?? entry.mode,
      };
      return { kind: 'topup', text: topupSuccess(result.amount, result.balance), topup };
    }
    return { kind: 'amount_failed', ...amountFailure(entry, key, result) };
  }

  /**
   * Обрабатывает обычное сообщение пользователя.
   * Возвращает null, если сообщение не относится к незавершённому диалогу
   * (в том числе если его написал кто-то другой), иначе — текст ответа бота.
   */
  function handleUserMessage({ channelId, userId, content }) {
    const key = keyOf(channelId, userId);
    const entry = pending.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= now()) {
      deleteSession(entry.sessionId);
      return { kind: 'expired', text: MSG.expired };
    }

    const text = typeof content === 'string' ? content.trim() : '';
    if (!text) return null;

    const outcome = entry.stage === 'code' ? handleCode(entry, key, text) : handleAmount(entry, key, text);
    logger?.debug?.('Сообщение в диалоге AdminDLC', {
      userId,
      sessionId: entry.sessionId,
      stage: entry.stage,
      outcome: outcome.kind,
    });
    return outcome;
  }

  return {
    setPending,
    cancelPending,
    cancelPendingForUser,
    handleUserMessage,
    sweep,
    get size() {
      return pending.size;
    },
  };
}
