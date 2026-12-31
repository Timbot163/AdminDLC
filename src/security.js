import crypto from 'node:crypto';

import { CODE_ALPHABET, CODE_LENGTH } from './constants.js';

/** Криптостойкий код из 8 букв/цифр (например, G3y71OjK). */
export function generateCode() {
  let code = '';
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return code;
}

export function normalizeCode(input) {
  return typeof input === 'string' ? input.trim() : '';
}

export function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function timingSafeEqualStrings(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Коды не хранятся в открытом виде:
 * - HMAC с привязкой к ID сессии нужен для проверки;
 * - AES-256-GCM нужен только для доставки кода на сайт.
 * Ключи выводятся из SESSION_SECRET через HKDF.
 */
export function createCodeCrypto(secret) {
  const master = Buffer.from(String(secret), 'utf8');
  const encryptionKey = Buffer.from(
    crypto.hkdfSync('sha256', master, Buffer.alloc(0), 'admindlc:code-encryption:v1', 32),
  );
  const macKey = Buffer.from(
    crypto.hkdfSync('sha256', master, Buffer.alloc(0), 'admindlc:code-hmac:v1', 32),
  );

  return {
    generateCode,

    hashCode(sessionId, code) {
      return crypto
        .createHmac('sha256', macKey)
        .update(`${sessionId}:${code}`, 'utf8')
        .digest('hex');
    },

    verifyHash(sessionId, code, expectedHex) {
      const actual = Buffer.from(this.hashCode(sessionId, code), 'hex');
      const expected = Buffer.from(String(expectedHex || ''), 'hex');
      if (actual.length !== expected.length) return false;
      return crypto.timingSafeEqual(actual, expected);
    },

    encryptCode(sessionId, code) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
      cipher.setAAD(Buffer.from(String(sessionId), 'utf8'));
      const encrypted = Buffer.concat([cipher.update(String(code), 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [iv, tag, encrypted].map((part) => part.toString('base64url')).join('.');
    },

    decryptCode(sessionId, payload) {
      const [ivPart, tagPart, dataPart] = String(payload || '').split('.');
      if (!ivPart || !tagPart || !dataPart) throw new Error('Повреждённый зашифрованный код');
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        encryptionKey,
        Buffer.from(ivPart, 'base64url'),
      );
      decipher.setAAD(Buffer.from(String(sessionId), 'utf8'));
      decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataPart, 'base64url')),
        decipher.final(),
      ]);
      return decrypted.toString('utf8');
    },
  };
}

/** Разбирает сумму пополнения: только целое положительное число кредитов. */
export function parseCredits(input, maxTopup) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || !Number.isInteger(input)) return { ok: false };
    if (input < 1 || input > maxTopup) return { ok: false };
    return { ok: true, amount: input };
  }
  if (typeof input !== 'string') return { ok: false };

  const normalized = input.replace(/[\s_\u00a0\u202f]/g, '');
  if (!/^\d{1,16}$/.test(normalized)) return { ok: false };

  const amount = Number(normalized);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > maxTopup) return { ok: false };
  return { ok: true, amount };
}

export function formatCredits(amount) {
  return new Intl.NumberFormat('ru-RU').format(amount);
}
