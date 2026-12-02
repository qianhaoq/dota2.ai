<div align="center">

<a href="https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster">
  <img src="docs/assets/hero-banner.ru.svg" alt="dota2.ai — Смотрит ваш .dem-реплей. Доказывает каждое слово." width="100%">
</a>

<br>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 Патч 7.42 / 7.42a](https://img.shields.io/badge/Dota%202-7.42%20%2F%207.42a-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![DeepSeek Harness Плагин](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20Plugin&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![Лицензия: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial-d6b46a.svg)](LICENSE)

[**Реальный матч (`#9100904020`)**](#один-реальный-матч-от-и-до) · [**Возможности**](#полный-набор-инструментов-тренера) · [**Как это работает**](#как-это-работает) · [**Все платформы**](#используйте-dota2ai-везде) · [**Локальный запуск**](#локальный-запуск-и-участие) · [**Благодарности**](#благодарности--данные-api-и-зависимости) · [**English**](README.md) · [**简体中文**](README.zh-CN.md)

</div>

---

Большинство сервисов по Dota 2 ограничиваются сухим KDA после матча. **dota2.ai скачивает и разбирает ваш реальный `.dem`-реплей**, расследует смерти, драки, применение способностей, тайминги предметов и объекты через **23 инструмента поиска** и **проверяет кодом каждую метку времени, число и ссылку на событие** до того, как показать вам хоть слово — на **русском, английском и китайском языках** в Web, DeepSeek Harness Desktop, MCP и CLI.

---

## Один реальный матч, от и до

Всё ниже взято напрямую из реального матча в этом репозитории — **[Матч `#9100904020` (Beastmaster · Патч 7.42 · 42:31)](https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster)** — каждая секунда, урон, дистанция и перезарядка вычислены напрямую из разобранной `.dem`-трассы.

### 1. Что скрывает обычная таблица KDA

На бумаге Beastmaster сыграл отлично: **участие в 16 из 16 командных драк**, преимущество **+3 565 золота к 25:00**, образцовый Primal Roar сквозь Black King Bar по Phantom Assassin на **27:27** (оглушение **3.4 с** → убийство на **27:38**) и чистая драка **1 в 3 на 33:23** без смертей. Но Силы Тьмы проиграли на **42:31**.

### 2. Что на самом деле увидели инструменты реплея

Вместо догадок по итоговой статистике тренер запрашивает разобранную трассу. Вот точная запись инструмента `immunity_windows` для переломной драки (`30:26–30:48`):

```json
{
  "ref": "immune:phantom_assassin:3:beastmaster-primal_roar",
  "hero": "phantom_assassin",
  "modifier": "black_king_bar_immune",
  "clock": "30:34",
  "seconds": 7,
  "watched": {
    "state": "on_cooldown",
    "cooldown_left": 66,
    "last_cast": { "clock": "30:25", "target": "necrolyte", "seconds_before": 9.1 },
    "distance": 914
  }
}
```

Одна запись объясняет весь перелом:
- **На `30:34`** Phantom Assassin нажала **7-секундный Black King Bar** всего в **914 единицах** от вас и нанесла **8 524 урона по героям** — пока единственный стан Сил Тьмы сквозь BKB был на **перезарядке 66 секунд**, потому что ушёл в **Necrophos за 9.1 секунды до этого (`30:25`)**.
- **На `36:05`** (`death:beastmaster:9`) Beastmaster погиб с полными **2 915 HP** и готовым Primal Roar (всего 3 смерти с доступным ультом; только **4 из 10** применений попали по PA).
- **С `19:00` до `29:00`** (`window:beastmaster:2`) Силы Тьмы вели до **+3 565 золота**, но превратили в снесённую постройку лишь **1 из 6** выигранных драк (`22:57`) за 120 секунд, а Beastmaster закончил игру без Blink Dagger и Black King Bar.

### 3. Что попадает на ваш экран

<a href="https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster">
  <img src="docs/assets/review-verdict.ru.png" alt="Реальный разбор dota2.ai для матча 9100904020 на Beastmaster: главный вывод, правило на следующую игру, кликабельные моменты реплея и чат с тренером" width="100%">
</a>

<table>
  <tr>
    <td width="46%" valign="top">
      <a href="https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster">
        <img src="docs/assets/review-replay.ru.png" alt="2D-повтор 10 героев на миникарте на 27:27 с траекториями движения, логом способностей и ползунком времени" width="100%">
      </a>
      <p align="center"><sub><b>2D-повтор 10 героев</b> — посекундные позиции, лог кастов, скорость воспроизведения и переход в клиент Dota 2 в 1 клик (<code>dota_spectator_go_to_time</code>).</sub></p>
    </td>
    <td width="54%" valign="top">
      <a href="https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster">
        <img src="docs/assets/review-finding.ru.png" alt="Карточка доказательств, пересчитанная напрямую из трассы реплея: сравнение сборки Beastmaster с про-матчами патча 7.42 и конкретный совет" width="100%">
      </a>
      <p align="center"><sub><b>Карточки доказательств из трассы</b> — каждая карточка пересчитывается кодом напрямую из реплея (тексту модели на слово не верят), с про-статистикой нужного патча и правилом на следующую игру.</sub></p>
    </td>
  </tr>
</table>

> [!TIP]
> **Запустите это же демо локально за 10 секунд — без API-ключей и без сети:**
> ```bash
> git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai
> npm ci && npm run build && npm run preview:mock
> # Откройте http://localhost:4180/r/9100904020?lang=ru&hero=beastmaster
> ```
> Или откройте живой разбор прямо сейчас: **[dota2.ai/r/9100904020?lang=ru&hero=beastmaster](https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster)**.

---

## Полный набор инструментов тренера

Помимо поиска ошибок в одном матче, `dota2.ai` связывает план после драфта, командные игры в пати, межматчевые привычки и актуальные изменения патчей:

- **Разбор драфта и план победы 5v5** — Открывает глубокий разбор тактическим планом после драфта: плюсы и слабые места вашей команды, условие победы, задачи всех 5 союзных героев, угрозы и контригра против 5 врагов, а также порядок действий в драке 5v5 — с той же строгой проверкой через `verifyReview`.
- **Командный разбор пати по 3 этапам** — Разбор всей команды из 5 героев (Силы Света, Силы Тьмы или проигравшая сторона) по этапам: **лайнинг (`0:00–10:00`)**, **мидгейм (`10:00–25:00`)** и **поздние драки (`25:00+`)**. Доступны два тона — **дружеский с подколами** и **объективный**, со встроенными фильтрами тональности (без токсичности и зашитых формул «кто виноват») и удобной карточкой для чата команды.
- **Мой кабинет Dota 2 и межматчевые тренды** — Привяжите до **5 аккаунтов Steam** (основа + пати-смурфы), чтобы превратить `/` в личный кабинет: последний неразобранный матч, закреплённая **Карточка фокуса на следующую игру** с проверкой по новому реплею в один клик, срез игровых привычек, дневник практики и автоматическая передача **межматчевых трендов (`playerTrends`)** в новые разборы.
- **Живой советник по патчу** — Автоматически объединяет официальные мультиязычные патчноуты Valve по основному и буквенным обновлениям (`7.42` + `7.42a` + …) вместе со статистикой изменения винрейтов по рангам из STRATZ и отвечает на вопросы по патчу.

<img src="docs/assets/cockpit.ru.png" alt="Мой кабинет Dota 2: переключение аккаунтов, кнопка разбора последнего матча, закреплённая карточка фокуса с проверкой, срез игровых привычек, дневник практики и фильтр матчей" width="100%">

---

## Как это работает

<img src="docs/assets/architecture.ru.svg" alt="Архитектура dota2.ai: .dem-реплей Valve/Perfect World сжимается в ~250 КБ трассу, исследуется через 23 инструмента поиска, проходит кодовый шлюз verifyReview и рендерится как пересчитанные карточки доказательств" width="100%">

### Четыре инженерных правила честности тренера

| Инвариант | Как обеспечивается в коде |
| --- | --- |
| **Инструменты дают факты, модель выносит суждение** | Никакое жёсткое правило не решает «главную причину» или «кто виноват». Агент получает фактический `match_brief` и вызывает **23 инструмента поиска** (параллельно, до 28 шагов / 60 вызовов) с компактными сводками (`<= 24 КБ` на вызов, проверяется в CI через `agentToolBudget.test.ts`) и детализацией записей через `replay_query`. |
| **Ни одного неподтверждённого утверждения** | `verifyReview` (`lib/agent/review/verify.js`) сверяет каждую метку времени, число, долю покупок и `ref` с выводами инструментов *именно этого запуска*. Неподтверждённые фразы получают **1 раунд исправления**, после чего **удаляются**. Служебная разметка DeepSeek DSML перехватывается и не попадает в текст. |
| **Неизвестно — это не `false`** | Отсутствующие поля остаются `null` с явной записью в `gaps` и никогда не подменяются `0`, `false` или «нет». Эффекты способностей, цены предметов и перезарядки соответствуют **точному буквенному патчу и хотфиксу**, на котором был сыгран матч (`7.40` — `7.42a`). |
| **Доказательства пересчитываются из трассы** | Раскрываемые карточки и 2D-повторы миникарты строятся напрямую из трассы (`lib/agent/evidence.js`), а не из слов модели. Утверждения о вижне и тумане войны (`sightClaims`) отклоняются автоматически. |

<details>
<summary><b>Посмотреть все 23 инструмента поиска</b></summary>

| Область | Инструменты |
| --- | --- |
| Весь матч и макро | `match_overview`, `key_moments`, `decision_points`, `economy_and_tempo`, `siege_report`, `roshan_report`, `macro_report` |
| Драки, смерти и варды | `fight_report`, `fight_timeline`, `game_state`, `death_context`, `save_report`, `ward_report` |
| Способности и предметы | `ability_audit`, `skill_build`, `immunity_windows`, `item_analysis`, `power_spikes` |
| Драфт и лайнинг | `draft_and_timing`, `lane_report` |
| Детализация сырых записей | `replay_query` |
| Патчи, справочник и вики | `reference_lookup` |
| Веб-поиск (только чтение, без цитирования) | `web_search` |

</details>

### Честные ограничения (чего система не видит)

- **Обзор / Туман войны** — Места установки вардов известны, но кто кого видел — нет. Тренер указывает дистанции, но никогда не угадывает вижн.
- **Положение линий крипов** — Добивания и источники золота известны, но точные координаты пачек крипов пока не извлекаются (`#360`).
- **Устаревшие реплеи** — Valve хранит реплеи примерно две недели. Ранее архивированные `.dem`-файлы пересобираются прямо из архива; локальный `.dem` также можно загрузить на странице матча в вебе (если прямая загрузка включена), импортировать прямо в панели DeepSeek Harness (выбор файла, сканирование Steam `replaysDir` или локальный путь при заданном `extractorBin`) или разобрать локально через CLI (`dota2ai prepare <matchId> --dem <path>`). Если `.dem` недоступен, но матч разобран в OpenDota, доступен явно отмеченный **упрощённый разбор по OpenDota** (лайнинг, экономика, предметы, варды, Рошан — без посекундных позиций и 2D-повтора); неразобранные старые матчи остаются в режиме таблицы счёта.
- **Приоритет советов** — Код проверяет факты, но не субъективную стратегию. Если точный по фактам вывод упустил реальную причину поражения, поделитесь матчем в [#164](https://github.com/qianhaoq/dota2.ai/issues/164).

---

## Используйте dota2.ai везде

Одно чистое ядро разбора питает четыре интерфейса — с полноценной поддержкой **русского (`ru`), английского (`en`) и китайского (`zh`)** языков в Web, плагине DSH, MCP и CLI:

| Интерфейс | Для чего подходит | Настройка | API Key | Лимиты |
| --- | --- | --- | --- | --- |
| **[DeepSeek Harness Desktop](#рекомендуется-deepseek-harness-desktop)** *(Рекомендуется)* | Регулярные разборы и полный UI | Установить приложение + 1 фраза | Ваш (в DSH) | **Без лимитов**, всё локально |
| **[Web (`dota2.ai`)](https://dota2.ai/?lang=ru)** | Быстрый запуск в браузере и шеринг | Вставить ID матча или код друга | Не нужен | Общий дневной лимит сайта |
| **[MCP-сервер](#mcp-claude-code-codex-gemini-cli-cursor-vs-code)** | ИИ-помощники и IDE | 1 команда или установка в 1 клик | Не нужен | Общий дневной лимит сайта |
| **[CLI и HTTP API](#cli-и-http-api)** | Скрипты, пайплайны и свои агенты | Локальный клон / `curl` | Не нужен | Лимит на клиента |

> **Сколько длится разбор?** Обычно **~2 минуты** (~45–60 с на скачивание и парсинг реплея, ~60–90 с на расследование и написание разбора). При медленных зеркалах реплеев (основной регион ограничен 7 минутами с автоматическим переключением на резервный/CN-воркер Perfect World в рамках 14-минутного бюджета) или в сложных 60-минутных матчах с расширенным бюджетом разбор может занять на пару минут дольше.

### Рекомендуется: DeepSeek Harness Desktop

Запускайте полноценное рабочее пространство `dota2.ai` нативно в десктопном приложении **[DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) со своим ключом DeepSeek API — **без терминала, без установки Node.js, без очередей, а все трассы и разборы хранятся приватно на вашем компьютере**.

1. **Установите [DeepSeek Harness](https://www.deepseek.com/harness/)** и войдите или добавьте свой **DeepSeek API Key**.
2. **Вставьте одно сообщение** в любой чат (автоматически установит `@qianhaoq/dsh-dota2ai` из npm / npmmirror):
   ```text
   Install the dota2.ai Dota 2 replay coach plugin @qianhaoq/dsh-dota2ai into my active desktop profile, then tell me how to open dota2.ai in the left sidebar.
   ```
3. **Нажмите `dota2.ai` в левой панели**, чтобы открыть страницу разбора и личный кабинет — или напишите прямо в чате: *«Разбери мой матч Dota 2 9100904020 на Beastmaster на русском».*

<details>
<summary><b>Установка на Linux / в терминале (<code>dsh web</code>) и 9 локальных инструментов DSH</b></summary>

Требуется Node 24.9+ и DSH `0.2.x` (`>= 0.2.1-rc.3`):

```sh
npm install -g pnpm @deepseek-ai/dsh@0.2.2-rc.5
dsh plugin --profile web add @qianhaoq/dsh-dota2ai
DEEPSEEK_API_KEY=sk-... dsh web
```

Общий локальный кэш `$DSH_HOME/dota2ai` и 9 сессионных инструментов ([`packages/dsh`](packages/dsh/README.md)):

| Инструмент | Что делает |
| --- | --- |
| `dota2ai_replay_review` | Полный проверенный разбор реплея на вашей модели DSH (`en \| zh \| ru`; автоопрос `parsing` / `reviewing`) |
| `dota2ai_recent_matches` | Недавние публичные матчи по коду друга Steam, SteamID64 или ссылке на профиль |
| `dota2ai_match_scoreboard` | Фактическая таблица 10 игроков, предметы, график золота и `data_gaps` |
| `dota2ai_replay_ask` | Ответы на уточняющие вопросы по разобранной трассе реплея (`en \| zh \| ru`) |
| `dota2ai_hero_matchup` | Статистика матчапа героев в про-играх и по рангам |
| `dota2ai_wiki_lookup` | Офлайн-поиск по Dota 2 Wiki: механики, формулы, нюансы героев/предметов, таблицы и матрицы взаимодействий (`mode="interact"`) |
| `dota2ai_focus_check` | Проверка закреплённой фокус-карты по разобранному матчу на вашей модели DSH с доказательствами из реплея |
| `dota2ai_player_trends` | Межматчевые привычки и динамика игрока с разделением на коров и саппортов из кэшированных реплеев |
| `dota2ai_patch_advisor` | Советник по патчу и мете на вашей модели DSH по патчноутам Valve, данным STRATZ и офлайн-вики |

</details>

### MCP (Claude Code, Codex, Gemini CLI, Cursor, VS Code)

| Клиент | Команда установки |
| --- | --- |
| **Claude Code** | `claude mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Codex** | `codex mcp add dota2ai --url https://dota2.ai/mcp` |
| **Gemini CLI** | `gemini mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **VS Code** | `code --add-mcp '{"name":"dota2ai","type":"http","url":"https://dota2.ai/mcp"}'` |
| **Cursor** | [Установить в Cursor в 1 клик](https://cursor.com/en/install-mcp?name=dota2ai&config=eyJ1cmwiOiJodHRwczovL2RvdGEyLmFpL21jcCJ9) |
| **Streamable HTTP** | `https://dota2.ai/mcp` (документация: [`packages/mcp`](packages/mcp/README.md)) |

Нет MCP-клиента? Укажите любому веб-агенту файл [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt).

### CLI и HTTP API

```bash
node packages/cli/bin/dota2ai.js recent <код-друга-или-ссылка-профиля> --lang ru
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang ru
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend --lang ru
node packages/cli/bin/dota2ai.js prepare 9091400302 --dem /path/to/9091400302.dem [--out <traceDir>] --lang ru
node packages/cli/bin/dota2ai.js wiki mechanic "debuff immunity" --lang ru [--section <heading>] [--offset N]
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang ru
```

Каждая команда CLI поддерживает `--lang en|zh|ru` и `--json` ([`packages/cli`](packages/cli/README.md), навыки агента: [`dota2ai-coach`](packages/cli/skills/dota2ai-coach/SKILL.md), [`dota2-wiki`](packages/cli/skills/dota2-wiki/SKILL.md)); статьи механик возвращают оглавление `toc`, позволяющее читать нужный раздел через `--section <heading>`, а для продолжения обрезанных статей длиннее 22 000 символов передайте `--offset <next_offset>` (смещение в символах). Публичный HTTP API (`GET /api/agent/<match>`, `GET /api/agent/<match>/scoreboard`, `GET /api/agent/wiki`, `GET /api/agent/players/<accountId>/profile`): см. [`llms.txt`](https://dota2.ai/llms.txt).

---

## Локальный запуск и участие

Требуется **Node 20.10+**.

```bash
npm ci
npm run build && npm run preview:mock    # Офлайн-демо на http://localhost:4180 (без API-ключей)

cp .env.example .env                     # Экспортируйте переменные в shell; server.js сам .env не читает
npm run start:dev                        # Vite (:5173) + Express (:8080)
```

```text
lib/agent/                        Агент разбора: цикл, 23 инструмента, verifyReview, доказательства, пати-разбор, чат
lib/upstream/                     Клиенты источников данных (OpenDota, STRATZ, Steam Web API, Steam GC, odota/parser)
lib/data/                         Снимки констант 7.40–7.42a и хотфиксов, про-данные и статистика по рангам
lib/data/wiki/                    Офлайн-снимок Dota 2 Wiki, движок поиска и компилятор взаимодействий героев/предметов
packages/review-engine/src/trace  Чистый построитель трассы реплея и примитивы запросов
src/agent/, src/coach/, src/user/ Страница разбора, план 5v5, пати-разбор, Мой кабинет Dota 2, мультиаккаунт
packages/dsh/, packages/mcp/      Нативный плагин DeepSeek Harness и Streamable HTTP MCP-сервер
packages/cli/                     Онлайн/офлайн CLI и инструмент запросов к трассе
services/steam-retriever/         Опциональный self-hosted клиент Dota 2 Game Coordinator
server.js                         Сервер Express
```

Проверка перед PR: `npx tsc --noEmit && node --check server.js && npm run build && npm test`. Подробная документация: [`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md), [`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md).

<details>
<summary><b>Переменные окружения</b></summary>

| Переменная | Что включает |
| --- | --- |
| `DEEPSEEK_API_KEY` | Агент разбора, командный разбор пати, чат по реплею и советник по патчу |
| `STEAM_WEB_API_KEY` | Резервный профиль Steam (`GetPlayerSummaries`), разрешение Vanity URL и список матчей |
| `DOTA_EXTRACT_BIN`, `AGENT_TRACE_DIR`, `AGENT_REVIEW_DIR`, `AGENT_REPLAY_DIR` | Локальный парсинг `.dem`-реплеев, дисковый кэш и локальный LRU-архив `.dem` |
| `AGENT_BUCKET`, `REPLAY_ARCHIVE_BUCKET`, `REPLAY_ARCHIVE_PREFIX`, `REPLAY_ARCHIVE_DISABLED`, `TRACE_WORKER_URL`, `TRACE_WORKER_FALLBACK_URL`, `TRACE_WORKER_PREFER_FALLBACK_CN` | Внешний воркер парсинга с резервным / CN-зеркалом Perfect World, постоянным архивом `.dem` и хранилищем GCS |
| `OPENDOTA_API_KEY`, `STRATZ_API_TOKEN` | Повышенные лимиты API и резервный источник матчей / ранговой статистики |

</details>

<details>
<summary><b>Многоуровневая офлайн-оценка, обратная связь и скрипты калибровки</b></summary>

| Назначение | Команда |
| --- | --- |
| **Бесплатная проверка фактов трассы** (без LLM) | `node scripts/eval-facts.mjs --traces <dir> [--rubrics evals/reviews] [--lang zh]` |
| **Дешёвый зонд по предметам** | `node scripts/probe-chat.mjs <traces dir> --lang zh --players <match>.<hero>,… --kinds answer_to_top_killer --repeat 10` |
| **Полный прогон оценки и базовой линии** | `node scripts/eval-run.mjs --traces <dir> --out <dir> [--provider deepseek\|glm\|openai] [--games <match>.<hero>,…] [--runs N] [--concurrency 4]` (`--provider openai` требует отдельный `EVAL_OPENAI_API_KEY` и `OPENAI_MODEL`) · `scripts/eval-baseline.mjs pull\|push` |
| **Офлайн-оценка по рубрикам и опциональный судья** | `node scripts/eval-review.mjs <reviews dir> [--rubrics evals/reviews] [--baseline base.json] [--judge --budget 2 --floor 10]` |
| **Аудит отзывов читателей → рубрики** | `node scripts/feedback-report.mjs <feedback dir> [--markdown] [--include-internal]` · `scripts/feedback-to-rubric.mjs <feedback dir> [--out evals/reviews] [--include-internal]` |
| **Офлайн-триаж без LLM** | `node scripts/triage-report.mjs <dir> [--days 7] [--prompt-version N] [--include-internal] [--markdown\|--json] [--out triage.md] [--json-out triage.json]` |
| **Сбор корпуса реплеев** (без LLM) | `node scripts/corpus-collect.mjs --out <dir> [--source mixed\|pro\|public] [--max 30] [--days 14] [--min-rank 60] [--patch <name>] [--reserve 400] [--extract <bin>] [--gcs gs://...] [--dry-run] [--json]` |
| **Бенчмарки корпуса и калибровка позиций 1–5** | `node scripts/corpus-benchmarks.mjs <traces dir> [--matches <dir>] [--out <file>] [--out-dir <dir>] [--manifest <file>] [--min-sample 30] [--bracket all\|under_40\|from_40_to_59\|from_60] [--patch <name>] [--coverage] [--json]` · `node scripts/calibrate.mjs --by-bracket` · `node scripts/calibrate-role.mjs <traces> <matches>` |
| **Модель вероятности победы и аудит XP** | `node scripts/wp-train.mjs --data <dir> [--schema v1\|v2 --baseline-brier <n>]` · `scripts/wp-audit-levels.mjs <traces> <matches>` |

</details>

---

## Благодарности — данные, API и зависимости

**dota2.ai** существует благодаря открытому сообществу данных Dota 2, официальным сервисам Valve и Perfect World, редакторам вики-энциклопедий и экосистеме открытого ПО. Искренне благодарим всех поставщиков данных, API и зависимостей за поддержку проекта:

### Источники данных, API и энциклопедии Dota 2

| Партнёр / Проект | Предоставляемые данные, API и инструменты |
| --- | --- |
| **[OpenDota](https://www.opendota.com/)** ([API Docs](https://docs.opendota.com/) · [`odota/dotaconstants`](https://github.com/odota/dotaconstants) · [`odota/parser`](https://github.com/odota/parser)) | Основной источник метаданных публичных матчей, истории игр, адресов реплеев (`cluster` и `replay_salt`), констант `/constants/*` (герои, предметы, способности, патчи), SQL Explorer с про-статистикой (сборки про-игроков, контрпредметы, про-матчапы, сбор корпуса), построитель исторических снимков патчей `dotaconstants` и опциональный self-hosted парсер `odota/parser`. |
| **[STRATZ](https://stratz.com/)** ([GraphQL API](https://stratz.com/api)) | Ранговая статистика публичных матчей от Рекрута до Титана (`heroStats`: матчапы героев и исходы линий, сборки и медианные тайминги по позициям и рангам, кривые винрейта по длительности матча, динамика винрейтов до/после патча), резервный источник матчей при недоступности OpenDota, определение граничных ID матчей для буквенных патчей и хотфиксов, опциональная фильтрация корпуса. *На всех экранах с ранговой статистикой указывается авторство STRATZ.* |
| **[DOTA2 刀塔百科 (`wiki.dota2.com.cn`)](https://wiki.dota2.com.cn/)** | Авторитетная китайская вики-энциклопедия Dota 2 на домене `dota2.com.cn` с подробной документацией по героям, способностям, предметам, игровым механикам, изменениям патчей и терминологии — важный справочный источник для нашей базы знаний и сверки механик на китайском языке. |
| **[Valve Corporation](https://www.dota2.com/) и [Perfect World (完美世界)](https://www.dota2.com.cn/)** | Официальный `www.dota2.com/datafeed` с мультиязычными (`english`, `schinese`, `russian`) патчноутами, локализованными названиями и улучшениями Aghanim's Scepter / Shard; официальные серверы `.dem`-реплеев Valve (`replay*.valve.net`) и Perfect World CN (`replay*.dota2.com.cn`); Steam Web API (`GetPlayerSummaries`, `ResolveVanityURL`, `GetMatchHistory`) и Steam CDN; протокол Dota 2 Game Coordinator (через опциональный `services/steam-retriever`). |
| **[Dotabuff](https://www.dotabuff.com/) Open Source** ([`manta`](https://github.com/dotabuff/manta) · [`d2vpkr`](https://github.com/dotabuff/d2vpkr)) | `dotabuff/manta` (Go-парсер Source 2 `.dem`, лежащий в основе `dota-extract`) и `dotabuff/d2vpkr` (распакованные игровые скрипты Valve по каждому обновлению — основа точных снимков всех буквенных патчей и хотфиксов с `7.40` по `7.42a` и операторов Scepter/Shard). |
| **[SteamDatabase](https://steamdb.info/)** ([`GameTracking-Dota2`](https://github.com/SteamDatabase/GameTracking-Dota2) · [`Protobufs`](https://github.com/SteamDatabase/Protobufs)) | Резервная официальная локализация старых способностей и определения Protobuf для Dota 2 Game Coordinator (`services/steam-retriever`). |

### ИИ-модели, агентские протоколы и открытые библиотеки

- **ИИ и плагины**: [DeepSeek](https://www.deepseek.com/) ([DeepSeek API](https://api-docs.deepseek.com/), DeepSeek Search API и [DeepSeek Harness `@deepseek-ai/dsh`](https://www.deepseek.com/harness/)), [Model Context Protocol (`@modelcontextprotocol/sdk`)](https://modelcontextprotocol.io/), [`openai`](https://github.com/openai/openai-node).
- **Веб, движок и рантайм**: [React](https://react.dev/), [React Router](https://reactrouter.com/), [Vite](https://vite.dev/), [TypeScript](https://www.typescriptlang.org/), [Express](https://expressjs.com/), [Node.js](https://nodejs.org/), [`ws`](https://github.com/websockets/ws), [`lucide-react`](https://lucide.dev/), [`ajv`](https://ajv.js.org/), [`zod`](https://zod.dev/), [`jsonrepair`](https://github.com/josdejong/jsonrepair), [`esbuild`](https://esbuild.github.io/).
- **Steam GC и тестирование**: [`steam-user`](https://github.com/DoctorMcKay/node-steam-user), [`protobufjs`](https://github.com/protobufjs/protobuf.js), [Vitest](https://vitest.dev/), [Playwright](https://playwright.dev/), [Testing Library](https://testing-library.com/), [`@axe-core/playwright`](https://github.com/dequelabs/axe-core-npm).

---

## Лицензия

[PolyForm Noncommercial 1.0.0](LICENSE) — бесплатно для личных разборов, обучения, исследований и собственных некоммерческих инструментов и агентов (сохраняйте файл лицензии и строку `Required Notice` в любой копии). Коммерческий хостинг, подписки, реклама, перепродажа API или использование в платных продуктах для коучинга, бустинга, ставок или аналитики требуют коммерческой лицензии — свяжитесь с автором через GitHub.

<sub>Фанатский проект, не аффилированный и не одобренный Valve Corporation или Perfect World. Dota, Dota 2 и Steam являются товарными знаками Valve Corporation. Данные матчей получены из публичных API [OpenDota](https://www.opendota.com/) и [STRATZ](https://stratz.com/), а также официальных реплеев Valve / Perfect World; ранговая статистика — [STRATZ](https://stratz.com/); справочные материалы на китайском языке — [DOTA2 刀塔百科](https://wiki.dota2.com.cn/).</sub>
