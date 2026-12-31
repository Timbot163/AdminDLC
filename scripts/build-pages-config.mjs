import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Готовит site/config.js для GitHub Pages.
 * ADMIN_DLC_API_URL — публичный адрес backend (например, https://admin-dlc.example.com).
 * Если переменная не задана, сайт останется статичным и покажет подсказку при входе.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = (process.env.ADMIN_DLC_API_URL || '').trim().replace(/\/+$/, '');

if (raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    console.error(`ADMIN_DLC_API_URL не является корректным URL: "${raw}"`);
    process.exit(1);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    console.error('ADMIN_DLC_API_URL должен начинаться с http:// или https://');
    process.exit(1);
  }
}

const config = {
  apiBaseUrl: raw,
  staticSite: true,
};

const target = path.join(ROOT, 'site', 'config.js');
const content = `/* Сгенерировано scripts/build-pages-config.mjs для GitHub Pages. */
window.ADMIN_DLC_CONFIG = Object.freeze(${JSON.stringify(config, null, 2)});
`;
fs.writeFileSync(target, content, 'utf8');
console.log(
  raw
    ? `site/config.js: API = ${raw}`
    : 'site/config.js: API не указан (задайте ADMIN_DLC_API_URL в переменных репозитория GitHub).',
);
