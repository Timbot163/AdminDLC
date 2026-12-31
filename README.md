# AdminDLC

Discord-бот и сайт для пополнения кредитов по коду подтверждения. Администратор (владелец) выдаёт пользователю код из 8 символов в личные сообщения или в личный кабинет на сайте, пользователь вводит код в Discord, указывает сумму — и баланс сразу увеличивается.

> AdminDLC не является официальным продуктом Discord Inc.

## Возможности

- **Глобальный переключатель.** Владелец одной командой включает или выключает AdminDLC для всех пользователей. При выключении `/admindlc` и `/admindlc11` отвечают: «⛔ AdminDLC выключен для всех пользователей.».
- **Бан и разбан по ID.** Забаненный пользователь не может пользоваться ботом, а его активные коды закрываются.
- **Два способа получить код:**
  - `/admindlc` — код из 8 символов (например, `G3y71OjK`) приходит в личные сообщения от бота;
  - `/admindlc11` — код появляется в личном кабинете на сайте (нужен вход через Discord).
- **Код и сумма — обычными сообщениями в чат.** После команды бот пишет в канал, пользователь отправляет код и сумму сообщениями. Бот принимает ответ только от автора команды и только в том же канале. Ответы бота видны всем участникам канала.
- **Сайт с личным кабинетом:** вход через Discord OAuth2, баланс, активный код для `/admindlc11` с таймером и прогрессом, история пополнений.
- **Установка куда угодно:** команды регистрируются для сервера и для пользователя (User Install), поэтому бот работает и в личных сообщениях Discord.
- **Безопасность:** коды не хранятся открытым текстом (HMAC-SHA256 + AES-256-GCM), ограничение попыток и времени жизни, одноразовые OAuth-тикеты, хэшированные bearer-токены, CSP, CORS по списку источников, rate limit.

## Команды

| Команда | Кто может | Что делает |
| --- | --- | --- |
| `/admindlc` | любой пользователь | Отправляет 8-символьный код в ЛС; пользователь пишет код и сумму сообщениями в чат |
| `/admindlc11` | любой зарегистрированный на сайте пользователь | Показывает код в личном кабинете на сайте; пользователь пишет код и сумму сообщениями в чат |
| `/admindlcon` | только владельцы | Включает AdminDLC для всех |
| `/admindlcoff` | только владельцы | Выключает AdminDLC для всех |
| `/ban user_id [reason]` | только владельцы | Банит пользователя по ID (причина необязательна) |
| `/unban user_id` | только владельцы | Разбанивает пользователя по ID |

ID владельцев зашиты в `src/constants.js`: `1223691710627057745` и `1155489373509390406`.

### Сценарий пополнения

1. Пользователь вызывает `/admindlc` или `/admindlc11` в канале (или в личных сообщениях с ботом).
2. Бот создаёт сессию на 10 минут и отправляет код: в ЛС (`/admindlc`) или на сайт (`/admindlc11`).
3. Бот публично пишет в канал: «Введите код, который отправил вам администратор в Личные Сообщения…» (или «…на сайт…») и отмечает автора команды.
4. Пользователь отправляет код обычным сообщением в этот же чат. Бот реагирует только на сообщения автора команды; сообщения других участников игнорируются. Неверный код — «❌ Неправильный код.» и остаток попыток (всего 5). После пятой ошибки сессия блокируется.
5. Правильный код — бот пишет: «✅ Код правильный. Сколько кредитов хотите пополнить?». Пользователь отправляет сумму следующим сообщением в тот же чат.
6. Сумма — целое число от 1 до `1 000 000 000` (можно с пробелами: `1 000`).
7. Бот начисляет кредиты и отвечает: «Вы пополнили баланс на N кредитов. Сколько кредитов на балансе: M.» На сайте баланс и история обновляются автоматически.

Чтобы бот читал сообщения в каналах сервера, приложение должно быть установлено на сервер (Guild Install с scope `bot`) и для него должен быть включён привилегированный интент **Message Content Intent** (Bot → Privileged Gateway Intents в Developer Portal). В личных сообщениях с ботом код и сумма работают без этого интента.

## Структура проекта

```
AdminDLC/
├── src/
│   ├── index.js              # запуск бота + сайта + API
│   ├── config.js             # загрузка и проверка переменных окружения
│   ├── constants.js          # владельцы, лимиты, TTL, URL Discord
│   ├── security.js           # генерация кодов, HMAC, AES-GCM, токены, parseCredits
│   ├── db.js                 # SQLite (better-sqlite3), схема и миграции
│   ├── store.js              # SQL-слой: пользователи, баны, сессии, транзакции, аудит
│   ├── logger.js             # структурированный логгер
│   ├── services/
│   │   └── dlc-service.js    # бизнес-логика кода и пополнения
│   ├── bot/
│   │   ├── index.js          # обработчики команд и сообщений в чате
│   │   ├── chat-flow.js      # диалог «код → сумма» в чате, привязка к автору команды
│   │   ├── commands.js       # описание и регистрация slash-команд
│   │   ├── components.js     # публичные и служебные payload-ы
│   │   └── messages.js       # тексты сообщений
│   └── web/
│       ├── app.js            # Express: статика, API, OAuth2, CSP, CORS
│       └── standalone.js     # запуск только сайта и API (без Discord)
├── site/                     # статический фронтенд (лендинг + кабинет)
│   ├── index.html
│   ├── config.js             # window.ADMIN_DLC_CONFIG (apiBaseUrl, staticSite)
│   ├── app.js                # клиентская логика и hash-маршрутизация
│   ├── styles.css / sections.css / dashboard.css / responsive.css
│   ├── 404.html
│   └── assets/               # логотип, favicon, иконка, аватар-заглушка
├── scripts/
│   ├── check.js              # проверка синтаксиса всех JS-файлов
│   ├── register-commands.js  # ручная регистрация slash-команд
│   ├── build-pages-config.mjs# генерация site/config.js для GitHub Pages
│   └── build-icons.js        # генерация site/assets/icon-512.png
├── test/                     # тесты node:test
├── .github/workflows/        # CI и деплой GitHub Pages
├── .env.example
└── package.json
```

## Быстрый старт

Требования: Node.js 22+ (проект проверен на Node 24.21.0) и npm.

```bash
npm install
cp .env.example .env    # Windows PowerShell: Copy-Item .env.example .env
```

Сгенерируйте секрет и впишите его в `.env`:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Заполните `.env` (минимум — `SESSION_SECRET`, `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`; для production ещё `PUBLIC_URL` с HTTPS). Затем:

```bash
npm start          # бот + сайт + API (нужны DISCORD_TOKEN и DISCORD_CLIENT_ID)
npm run web        # только сайт и API, без подключения к Discord
npm run dev        # то же, что start, с --watch
npm run register   # регистрация slash-команд вручную
```

После запуска сайт доступен по `PUBLIC_URL` (локально — `http://localhost:3000`).

### Проверки

```bash
npm run check      # синтаксис всех JS-файлов
npm test           # 72 теста (node:test): security, config, store, dlc-service, web, bot-ui, chat-flow
npm run icons      # перегенерировать site/assets/icon-512.png
```

## Настройка в Discord Developer Portal

1. Создайте приложение на <https://discord.com/developers/applications>.
2. **General Information** → скопируйте **Application ID** в `DISCORD_CLIENT_ID`.
3. **Bot** → **Reset Token** → скопируйте токен в `DISCORD_TOKEN`. Там же включите **Message Content Intent** (Privileged Gateway Intents) и сохраните изменения — иначе бот не увидит код и сумму в сообщениях на сервере. Остальные привилегированные интенты не нужны.
4. **OAuth2** → скопируйте **Client Secret** в `DISCORD_CLIENT_SECRET`; в **Redirects** добавьте `PUBLIC_URL/api/auth/discord/callback` (например, `https://admin-dlc.example.com/api/auth/discord/callback`). Используется только scope `identify`.
5. **Installation** → включите **Guild Install** и **User Install**:
   - Guild Install scopes: `bot`, `applications.commands`;
   - User Install scopes: `applications.commands`;
   - Install link можно не настраивать — ссылки для добавления бота сайт строит сам (блок статуса внизу лендинга).
6. Запустите бота (`npm start`) — команды зарегистрируются глобально автоматически. Для мгновенной регистрации на тестовом сервере задайте `DISCORD_DEV_GUILD_ID` и выполните `npm run register` (или запустите бота с этой переменной).
7. Добавьте приложение на сервер или к себе в аккаунт через ссылку на сайте либо через **Install Link** в Developer Portal. Команды появятся в панели команд Discord.

> Глобальная регистрация команд в Discord может занимать несколько минут.

## Переменные окружения

| Переменная | Обязательна | По умолчанию | Описание |
| --- | --- | --- | --- |
| `NODE_ENV` | нет | `development` | `production` требует `SESSION_SECRET` и включает флаг production |
| `PORT` | нет | `3000` | Порт HTTP-сервера |
| `HOST` | нет | `0.0.0.0` | Интерфейс прослушивания |
| `PUBLIC_URL` | для OAuth | `http://localhost:PORT` | Публичный адрес backend (HTTPS в production), без слэша на конце |
| `FRONTEND_URL` | для GitHub Pages | равен `PUBLIC_URL` | Куда OAuth возвращает пользователя с тикетом (может содержать путь, например `https://timbot163.github.io/AdminDLC`) |
| `SESSION_SECRET` | в production | генерируется в dev | Секрет ≥ 32 символов; из него через HKDF получаются ключи HMAC и AES для кодов |
| `DISCORD_TOKEN` | для бота | — | Токен бота |
| `DISCORD_CLIENT_ID` | для бота и OAuth | — | Application ID (17–20 цифр) |
| `DISCORD_CLIENT_SECRET` | для OAuth и `/admindlc11` | — | Client Secret приложения |
| `DISCORD_DEV_GUILD_ID` | нет | — | ID тестового сервера: команды регистрируются только в нём |
| `DATABASE_PATH` | нет | `data/admindlc.sqlite` | Путь к файлу SQLite (относительно корня проекта) |
| `ADMIN_DLC_CODE_TTL_SECONDS` | нет | `600` | Время жизни кода, 60–3600 секунд |
| `ADMIN_DLC_MAX_ATTEMPTS` | нет | `5` | Попыток ввода кода, 1–20 |
| `ADMIN_DLC_MAX_TOPUP` | нет | `1000000000` | Максимум за одно пополнение (не больше 1 000 000 000) |
| `TRUST_PROXY` | нет | `0` | `1`/`true`, если сервер стоит за обратным прокси |
| `LOG_LEVEL` | нет | `info` (`silent` в test) | `debug`, `info`, `warn`, `error`, `silent` |

Пример заполнения для production за HTTPS-прокси:

```env
NODE_ENV=production
PORT=3000
HOST=127.0.0.1
PUBLIC_URL=https://admin-dlc.example.com
FRONTEND_URL=https://admin-dlc.example.com
SESSION_SECRET=<длинная случайная строка>
DISCORD_TOKEN=<токен бота>
DISCORD_CLIENT_ID=<application id>
DISCORD_CLIENT_SECRET=<client secret>
TRUST_PROXY=1
```

## Сайт и GitHub Pages

Статический фронтенд лежит в `site/` и умеет работать в двух режимах:

1. **Через Express** (`npm start` или `npm run web`). Express раздаёт `site/` и API на одном адресе `PUBLIC_URL`. Ничего дополнительно настраивать не нужно: `site/config.js` содержит `apiBaseUrl: ""` (относительные запросы).
2. **На GitHub Pages.** Workflow `.github/workflows/pages.yml` при пуше в `main` (и по кнопке **Run workflow**) пересобирает `site/config.js` скриптом `scripts/build-pages-config.mjs` и публикует `site/`.

Чтобы сайт на GitHub Pages заработал полностью, нужен публичный HTTPS-backend с запущенным `npm start`:

1. Задайте в репозитории GitHub переменную **Actions variable** `ADMIN_DLC_API_URL` = адрес backend (например, `https://admin-dlc.example.com`) — *Settings → Secrets and variables → Actions → Variables → New repository variable*. При ручном запуске workflow адрес можно указать во входном параметре `api_url`.
2. На backend пропишите:
   - `PUBLIC_URL=https://admin-dlc.example.com`
   - `FRONTEND_URL=https://timbot163.github.io/AdminDLC` (без завершающего слэша)
   - OAuth redirect URI в Discord: `https://admin-dlc.example.com/api/auth/discord/callback`
3. Перезапустите workflow Pages (или сделайте коммит в `main`).

OAuth-возврат всегда идёт на `FRONTEND_URL/#auth?ticket=...`; сайт обменивает одноразовый тикет на bearer-токен через `POST ${apiBaseUrl}/api/auth/exchange`. CORS на backend разрешает только origin из `PUBLIC_URL` и `FRONTEND_URL`.

Проверить генерацию локально можно командой `ADMIN_DLC_API_URL=https://admin-dlc.example.com npm run pages:config` (в PowerShell: `$env:ADMIN_DLC_API_URL='https://admin-dlc.example.com'; npm run pages:config`). Не коммитьте получившийся `site/config.js` с боевым адресом — workflow пересоберёт его сам.

Пока `ADMIN_DLC_API_URL` не задан, сайт на Pages работает как статическая витрина: статус показывает «API не задан», а при нажатии «Войти через Discord» объясняет, что нужно указать адрес API.

## Хостинг (Docker)

В репозитории есть `Dockerfile` и `.dockerignore`: образ собирает зависимости, запускает бота, сайт и API одной командой `node src/index.js` и слушает `0.0.0.0:3000`. База SQLite хранится в `/data/admindlc.sqlite` — для сохранности данных подключите постоянный том (volume/disk) на `/data`.

```bash
docker build -t admindlc .
docker run -d --name admindlc -p 3000:3000 \
  -v admindlc-data:/data \
  --env-file .env \
  admindlc
```

Для хостинга задайте переменные окружения: `NODE_ENV=production`, `HOST=0.0.0.0`, `PUBLIC_URL=https://ваш-домен`, `FRONTEND_URL=https://ваш-домен` (или адрес GitHub Pages), `TRUST_PROXY=1`, `DATABASE_PATH=/data/admindlc.sqlite`, `SESSION_SECRET`, `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`. Если сайт открывается с нескольких адресов (например, backend и GitHub Pages), перечислите дополнительные originы в `EXTRA_ALLOWED_ORIGINS` через запятую. В Discord Developer Portal добавьте `https://ваш-домен/api/auth/discord/callback` в OAuth2 → Redirects, а в GitHub Actions обновите `ADMIN_DLC_API_URL` на тот же адрес.

Готовый blueprint для Render.com — `render.yaml` (New → Blueprint → выбрать репозиторий). На бесплатных тарифах обычно нет постоянного диска и/или сервис засыпает без трафика — тогда баланс и пользователи в SQLite могут сброситься. Для стабильной работы 24/7 выбирайте площадку с постоянным томом (или VPS).

### Bot-Hosting.net (бесплатно, без карты)

1. Создайте аккаунт на <https://bot-hosting.net> и деплой типа **Application** с runtime **Node.js 24**.
2. Подключите GitHub-репозиторий (`Files` → Import from GitHub) или загрузите проект; в **Startup** укажите entry file `src/index.js` (либо команду `node src/index.js`).
3. В **Environment Variables** задайте: `NODE_ENV=production`, `HOST=0.0.0.0`, `TRUST_PROXY=1`, `PUBLIC_URL=https://<ваш-адрес>.apps.bot-hosting.cloud`, `FRONTEND_URL=https://timbot163.github.io/AdminDLC`, `SESSION_SECRET`, `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`. Порт задавать не нужно — приложение само берёт `SERVER_PORT`, который выдаёт площадка.
4. Во вкладке **Domains** нажмите **Activate domains** — появится постоянный HTTPS-адрес вида `https://<имя>.apps.bot-hosting.cloud`. Его же укажите в `PUBLIC_URL`, в OAuth2 → Redirects (`.../api/auth/discord/callback`) и в GitHub Actions variable `ADMIN_DLC_API_URL`.
5. Бесплатный план Bot-Hosting.net: 256 МБ RAM, 512 МБ диска, 1 деплой и ручное продление каждые 4 дня в панели.

## API

| Метод и путь | Назначение |
| --- | --- |
| `GET /api/health` | Проверка живости сервера |
| `GET /api/public/status` | Глобальный статус, ссылки установки бота, лимиты |
| `GET /api/auth/discord` | Старт входа через Discord (state в БД + HttpOnly cookie) |
| `GET /api/auth/discord/callback` | Callback OAuth: обмен кода, профиль, одноразовый login ticket |
| `POST /api/auth/exchange` | Обмен ticket на bearer-токен веб-сессии (30 дней) |
| `POST /api/auth/logout` | Выход, удаление веб-сессии |
| `GET /api/me` | Профиль, баланс, доступ, активный код сайта, история пополнений |

## Безопасность

- Коды генерируются из `[A-Za-z0-9]` длиной 8 символов; в БД хранятся только `HMAC-SHA256(sessionId, код)` и (для `/admindlc11`) шифртекст `AES-256-GCM` с привязкой к `sessionId`. Ключи выводятся из `SESSION_SECRET` через HKDF.
- Код действует 10 минут, даётся 5 попыток; новая сессия закрывает предыдущую активную; бан закрывает все сессии пользователя.
- Начисление выполняется в одной SQLite-транзакции: повторное применение сессии невозможно, максимум баланса — `1 000 000 000 000` кредитов.
- OAuth `state` привязан к HttpOnly-cookie и живёт 10 минут; login ticket одноразовый и живёт 2 минуты; bearer-токен хранится в БД только как SHA-256-хэш.
- Express использует `helmet` (CSP, запрет встраивания во фреймы, `nosniff` и т.д.), строгий CORS по списку источников и `express-rate-limit` на API.
- Все действия владельцев (включение/выключение, бан/разбан) пишутся в `audit_log`.

## Ограничения

- Для реального запуска бота и входа через Discord нужны собственные `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` — без них бот не подключается, а `/admindlc11` и вход на сайт отвечают, что OAuth не настроен.
- GitHub Pages раздаёт только статику. Без публичного HTTPS-backend (с `ADMIN_DLC_API_URL`) вход на сайте и выдача кода для `/admindlc11` на Pages работать не будут.
- SQLite хранит данные в одном файле (`data/admindlc.sqlite`); для продакшена имеет смысл регулярно делать резервные копии и держать файл на постоянном диске.
- Команды `/admindlc` и `/admindlc11` работают через slash-команды и сообщения в чате: нужна установка приложения на сервер (Guild Install, scope `bot` + `applications.commands`) и включённый **Message Content Intent**. При установке только на аккаунт (User Install) команды доступны, но бот не получает сообщения в чужих каналах сервера — там диалог возможен только в личных сообщениях с ботом.
- Если backend проброшен в интернет через SSH-туннель, публичная ссылка работает только пока запущены сам сервер (`npm start`) и туннель на этом ПК. Для круглосуточного доступа нужен постоянный сервер или VPS с HTTPS-доменом.
- В состоянии `NODE_ENV=production` без `PUBLIC_URL` с HTTPS OAuth-редирект и cookie будут работать некорректно.

## Лицензия

Проект распространяется как есть, без гарантий. Права на Discord и товарные знаки принадлежат Discord Inc.
