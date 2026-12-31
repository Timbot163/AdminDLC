import { openDatabase } from '../src/db.js';
import { createLogger } from '../src/logger.js';
import { createCodeCrypto } from '../src/security.js';
import { createDlcService } from '../src/services/dlc-service.js';
import { createStore } from '../src/store.js';

export const OWNER_ID = '1223691710627057745';
export const SECOND_OWNER_ID = '1155489373509390406';
export const USER_ID = '500000000000000001';
export const OTHER_USER_ID = '500000000000000002';
export const TEST_SECRET = 'unit-test-secret-0123456789abcdefghijklmnopqrstuvwxyz';

export function createClock(start = 1_750_000_000_000) {
  return {
    now: start,
    advance(ms) {
      this.now += ms;
    },
  };
}

/** Изолированное окружение: SQLite в памяти, управляемые часы, тихий логгер. */
export function createTestContext(options = {}) {
  const clock = options.clock ?? createClock();
  const db = openDatabase(':memory:');
  const store = createStore(db, { now: () => clock.now });
  const codeCrypto = createCodeCrypto(TEST_SECRET);
  const logger = createLogger('silent');
  const dlc = createDlcService({
    store,
    codeCrypto,
    codeTtlSeconds: options.codeTtlSeconds ?? 600,
    maxCodeAttempts: options.maxCodeAttempts ?? 5,
    maxTopup: options.maxTopup ?? 1_000_000_000,
    now: () => clock.now,
    logger,
  });

  return {
    db,
    store,
    codeCrypto,
    dlc,
    clock,
    logger,
    close() {
      if (db.open) db.close();
    },
  };
}
