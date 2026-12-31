import assert from 'node:assert/strict';
import test from 'node:test';

import { CODE_ALPHABET, CODE_LENGTH, OWNER_IDS } from '../src/constants.js';
import {
  createCodeCrypto,
  formatCredits,
  generateCode,
  generateToken,
  hashToken,
  normalizeCode,
  parseCredits,
  timingSafeEqualStrings,
} from '../src/security.js';
import { TEST_SECRET } from './helpers.js';

test('generateCode: 8 символов из допустимого алфавита', () => {
  assert.equal(CODE_LENGTH, 8);
  const seen = new Set();
  for (let index = 0; index < 100; index += 1) {
    const code = generateCode();
    assert.equal(code.length, 8);
    assert.match(code, /^[A-Za-z0-9]{8}$/);
    for (const char of code) assert.ok(CODE_ALPHABET.includes(char));
    seen.add(code);
  }
  assert.ok(seen.size > 90, 'коды должны быть случайными');
});

test('normalizeCode обрезает пробелы и не падает на не-строках', () => {
  assert.equal(normalizeCode('  G3y71OjK  '), 'G3y71OjK');
  assert.equal(normalizeCode('\nG3y71OjK\t'), 'G3y71OjK');
  assert.equal(normalizeCode(null), '');
  assert.equal(normalizeCode(undefined), '');
  assert.equal(normalizeCode(12345678), '');
});

test('parseCredits: принимает целые суммы и отклоняет мусор', () => {
  const max = 1_000_000_000;
  assert.deepEqual(parseCredits('500', max), { ok: true, amount: 500 });
  assert.deepEqual(parseCredits(' 42 ', max), { ok: true, amount: 42 });
  assert.deepEqual(parseCredits('1 000', max), { ok: true, amount: 1000 });
  assert.deepEqual(parseCredits('1_000_000', max), { ok: true, amount: 1_000_000 });
  assert.deepEqual(parseCredits('\u00a0500\u202f000', max), { ok: true, amount: 500_000 });
  assert.deepEqual(parseCredits('1000000000', max), { ok: true, amount: 1_000_000_000 });
  assert.deepEqual(parseCredits(500, max), { ok: true, amount: 500 });

  for (const bad of ['', '   ', '0', '-5', '1.5', '1,5', 'abc', '12abc', '1e3', '+5', '1000000001']) {
    assert.equal(parseCredits(bad, max).ok, false, `строка "${bad}" должна отклоняться`);
  }
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, null, undefined, {}, []]) {
    assert.equal(parseCredits(bad, max).ok, false, `значение ${String(bad)} должно отклоняться`);
  }
  assert.equal(parseCredits('99999999999999999999', max).ok, false);
  assert.equal(parseCredits('1', 1).ok, true);
  assert.equal(parseCredits('2', 1).ok, false);
});

test('formatCredits разделяет разряды', () => {
  assert.equal(formatCredits(12480).replace(/\D/g, ''), '12480');
  assert.equal(formatCredits(1000000000).replace(/\D/g, ''), '1000000000');
});

test('токены: длина, алфавит, детерминированный SHA-256', () => {
  const token = generateToken();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(generateToken(), token);
  assert.equal(generateToken(24).length, 32);
  assert.match(hashToken(token), /^[0-9a-f]{64}$/);
  assert.equal(hashToken(token), hashToken(token));
  assert.notEqual(hashToken(token), token);
});

test('timingSafeEqualStrings сравнивает без утечки длины', () => {
  assert.equal(timingSafeEqualStrings('state-123', 'state-123'), true);
  assert.equal(timingSafeEqualStrings('state-123', 'state-124'), false);
  assert.equal(timingSafeEqualStrings('short', 'much-longer-value'), false);
  assert.equal(timingSafeEqualStrings('', ''), true);
});

test('код привязан к сессии: HMAC и AES-GCM', () => {
  const crypto = createCodeCrypto(TEST_SECRET);
  const sessionA = '11111111-1111-4111-8111-111111111111';
  const sessionB = '22222222-2222-4222-8222-222222222222';
  const code = 'G3y71OjK';

  const hashA = crypto.hashCode(sessionA, code);
  assert.match(hashA, /^[0-9a-f]{64}$/);
  assert.equal(crypto.verifyHash(sessionA, code, hashA), true);
  assert.equal(crypto.verifyHash(sessionA, 'G3y71OjL', hashA), false);
  assert.equal(crypto.verifyHash(sessionB, code, hashA), false, 'хеш одной сессии не подходит другой');
  assert.equal(crypto.verifyHash(sessionA, code, 'not-hex'), false);
  assert.equal(crypto.verifyHash(sessionA, code, ''), false);

  const encrypted = crypto.encryptCode(sessionA, code);
  assert.equal(encrypted.split('.').length, 3);
  assert.equal(encrypted.includes(code), false, 'шифртекст не содержит код открытым текстом');
  assert.equal(crypto.decryptCode(sessionA, encrypted), code);
  assert.notEqual(crypto.encryptCode(sessionA, code), encrypted, 'каждый раз новый IV');
  assert.throws(() => crypto.decryptCode(sessionB, encrypted), 'чужой AAD не расшифровывается');

  const [iv, tag, data] = encrypted.split('.');
  const tampered = `${iv}.${tag}.${data.slice(0, -2)}${data.endsWith('AA') ? 'BB' : 'AA'}`;
  assert.throws(() => crypto.decryptCode(sessionA, tampered));
  assert.throws(() => crypto.decryptCode(sessionA, 'garbage'));
});

test('разные секреты дают несовместимые ключи', () => {
  const first = createCodeCrypto(TEST_SECRET);
  const second = createCodeCrypto(`${TEST_SECRET}-other`);
  const sessionId = '33333333-3333-4333-8333-333333333333';
  assert.notEqual(first.hashCode(sessionId, 'AbCdEf12'), second.hashCode(sessionId, 'AbCdEf12'));
  const encrypted = first.encryptCode(sessionId, 'AbCdEf12');
  assert.throws(() => second.decryptCode(sessionId, encrypted));
});

test('ID владельцев зашиты в константы', () => {
  assert.deepEqual([...OWNER_IDS], ['1223691710627057745', '1155489373509390406']);
});
