import { formatCredits } from '../security.js';

function ttlLabel(ttlSeconds) {
  if (ttlSeconds % 60 === 0) return `${ttlSeconds / 60} мин.`;
  return `${ttlSeconds} сек.`;
}

function creditsWord(amount) {
  const mod100 = amount % 100;
  const mod10 = amount % 10;
  if (mod100 >= 11 && mod100 <= 14) return 'кредитов';
  if (mod10 === 1) return 'кредит';
  if (mod10 >= 2 && mod10 <= 4) return 'кредита';
  return 'кредитов';
}

export const MSG = Object.freeze({
  disabled: '⛔ AdminDLC выключен для всех пользователей.',
  banned: '⛔ Вы забанены и не можете использовать бота AdminDLC.',
  notOwner: '⛔ Недостаточно прав. Эта команда доступна только владельцам бота.',

  enabledByOwner: '✅ AdminDLC включён для всех пользователей.',
  disabledByOwner: '⛔ AdminDLC выключен для всех пользователей.',
  notOwnerCannotBeBanned: '🛡️ Нельзя забанить владельца бота.',
  invalidUserId: '❌ Укажите корректный Discord ID — от 17 до 20 цифр.',
  alreadyBannedUpdate: '🔨 Пользователь забанен в AdminDLC (данные бана обновлены).',
  notBanned: 'ℹ️ Пользователь не находится в бан-листе.',
  unbanSuccess: '✅ Пользователь разбанен. Теперь он снова может использовать AdminDLC.',
  sessionNotFound: '⌛ Сессия не найдена или уже завершена. Запустите команду заново.',
  expired: '⌛ Время действия сессии истекло. Запустите команду заново, чтобы получить новый код.',
  alreadyVerified: '✅ Код уже принят.',
  wrongCode: '❌ Неправильный код.',
  locked: '❌ Неправильный код. Попытки исчерпаны.\nЗапустите команду заново, чтобы получить новый код.',
  codeCorrect:
    '✅ Код правильный.\n\nСколько кредитов хотите пополнить? Напишите сумму одним сообщением в этот чат (например, 500).',
  notVerified: 'Сначала подтвердите код, затем укажите сумму.',
  dmSendFailed:
    '⚠️ Не удалось отправить код в личные сообщения. Разрешите личные сообщения от участников сервера или установите приложение AdminDLC себе на аккаунт и попробуйте снова.',
  siteNotConfigured:
    '⚙️ Вход через Discord на сайте ещё не настроен. Сообщите владельцу бота: нужны параметры DISCORD_CLIENT_SECRET и PUBLIC_URL.',
  needSiteRegistration:
    '🌐 Чтобы использовать /admindlc11, сначала зарегистрируйтесь на сайте через Discord.\n\n1. Откройте сайт.\n2. Нажмите «Войти через Discord».\n3. Вернитесь в Discord и снова выполните /admindlc11.',
  dmPrompt:
    '📩 Код отправлен вам в личные сообщения.\n\nВведите код, который отправил вам администратор в Личные Сообщения, — просто напишите его в этот чат.',
  sitePrompt:
    '🌐 Код отправлен на сайт в личный кабинет.\n\nВведите код, который отправил вам администратор на сайт, — просто напишите его в этот чат.',
  genericError: '⚠️ Не удалось выполнить действие. Попробуйте ещё раз.',
  sessionExpiredHint: 'Запустите команду заново, чтобы получить новый код.',
});

export function dmCodeMessage(code, ttlSeconds) {
  return [
    '🔐 Код подтверждения AdminDLC:',
    '',
    `\`${code}\``,
    '',
    `Введите его в Discord в течение ${ttlLabel(ttlSeconds)}. Никому не сообщайте код: он действует только для вашего аккаунта.`,
  ].join('\n');
}

export function banSuccess(userId, reason, wasBanned) {
  const lines = [
    wasBanned
      ? `🔨 Бан пользователя \`${userId}\` обновлён.`
      : `🔨 Пользователь \`${userId}\` забанен в AdminDLC.`,
  ];
  if (reason) lines.push(`Причина: ${reason}`);
  lines.push('Незавершённые сессии пользователя закрыты.');
  return lines.join('\n');
}

export function invalidAmount(maxTopup) {
  return `❌ Некорректная сумма. Введите целое положительное число от 1 до ${formatCredits(maxTopup)}, например 500.`;
}

export function balanceLimit() {
  return '⚠️ После пополнения баланс превысит допустимый максимум. Укажите сумму меньше.';
}

export function topupSuccess(amount, balance) {
  return [
    `✅ Готово! Вы пополнили баланс на ${formatCredits(amount)} ${creditsWord(amount)}.`,
    '',
    `💳 Сколько кредитов на балансе: **${formatCredits(balance)}**.`,
  ].join('\n');
}
