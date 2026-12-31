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

  /** Отменяет незавершённый диалог пользователя в канале и возвращает его (чтобы погасить старую сессию). */
  function cancelPending(channelId, userId) {
    const key = keyOf(channelId, userId);
    const entry = pending.get(key) ?? null;
    if (entry) pending.delete(key);
    return entry;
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
        entry.stage = 'amount';
        return { text: MSG.codeCorrect };
      case 'locked':
        pending.delete(key);
        return { text: MSG.locked };
      case 'expired':
        pending.delete(key);
        return { text: MSG.expired };
      case 'disabled':
        pending.delete(key);
        return { text: MSG.disabled };
      case 'banned':
        pending.delete(key);
        return { text: MSG.banned };
      default:
        pending.delete(key);
        return { text: MSG.sessionNotFound };
    }
  }

  function handleCode(entry, key, rawCode) {
    const result = dlc.verifyCode({ sessionId: entry.sessionId, userId: entry.userId, rawCode });
    if (result.ok) {
      entry.stage = 'amount';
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
        entry.stage = 'code';
        return { text: MSG.notVerified };
      case 'expired':
        pending.delete(key);
        return { text: MSG.expired };
      case 'disabled':
        pending.delete(key);
        return { text: MSG.disabled };
      case 'banned':
        pending.delete(key);
        return { text: MSG.banned };
      default:
        pending.delete(key);
        return { text: MSG.sessionNotFound };
    }
  }

  function handleAmount(entry, key, rawAmount) {
    const result = dlc.applyTopup({ sessionId: entry.sessionId, userId: entry.userId, rawAmount });
    if (result.ok) {
      pending.delete(key);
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
      pending.delete(key);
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
    handleUserMessage,
    sweep,
    get size() {
      return pending.size;
    },
  };
}
