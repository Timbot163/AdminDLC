const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

/**
 * Минималистичный логгер без внешних зависимостей.
 * Никогда не логируйте коды, токены и содержимое .env.
 */
export function createLogger(level = 'info', scope = 'admindlc') {
  const threshold = LEVELS[level] ?? LEVELS.info;

  function write(kind, message, meta) {
    if ((LEVELS[kind] ?? 20) < threshold) return;
    const line = `${new Date().toISOString()} [${kind.toUpperCase()}] [${scope}] ${message}`;
    const method = kind === 'error' ? console.error : kind === 'warn' ? console.warn : console.log;
    if (meta && Object.keys(meta).length > 0) method(line, meta);
    else method(line);
  }

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
    child: (childScope) => createLogger(level, `${scope}:${childScope}`),
  };
}
