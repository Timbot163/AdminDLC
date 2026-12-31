/**
 * Неизменяемые настройки продукта.
 * ID владельцев намеренно зашиты в код: это единственные аккаунты,
 * которые могут управлять доступом к AdminDLC.
 */
export const OWNER_IDS = Object.freeze([
  '1223691710627057745',
  '1155489373509390406',
]);

export const OWNER_ID_SET = new Set(OWNER_IDS);

export const CODE_LENGTH = 8;
export const CODE_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export const DEFAULT_CODE_TTL_SECONDS = 600;
export const DEFAULT_MAX_CODE_ATTEMPTS = 5;
export const DEFAULT_MAX_TOPUP = 1_000_000_000;
export const MAX_BALANCE = 1_000_000_000_000;

export const SITE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const LOGIN_TICKET_TTL_MS = 2 * 60 * 1000;
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export const USER_ID_PATTERN = /^\d{17,20}$/;

// Права для установки на сервер: просмотр каналов (1024), отправка сообщений (2048),
// чтение истории сообщений (65536) — без них бот не сможет читать код и сумму из чата.
export const DISCORD_GUILD_INSTALL_PERMISSIONS = 1024 + 2048 + 65536;

export const DISCORD_INVITE_GUILD_URL = (clientId) =>
  `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&scope=bot%20applications.commands&permissions=${DISCORD_GUILD_INSTALL_PERMISSIONS}`;

export const DISCORD_INSTALL_USER_URL = (clientId) =>
  `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&integration_type=1&scope=applications.commands`;

export const DISCORD_OAUTH_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
export const DISCORD_OAUTH_TOKEN_URL = 'https://discord.com/api/v10/oauth2/token';
export const DISCORD_CURRENT_USER_URL = 'https://discord.com/api/v10/users/@me';
