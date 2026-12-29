<div align="center">

<a href="https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster">
  <img src="docs/assets/hero-banner.ru.svg" alt="dota2.ai — Смотрит ваш .dem-реплей. Доказывает каждое слово." width="100%">
</a>

<br>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 Патч 7.42 / 7.42a](https://img.shields.io/badge/Dota%202-7.42%20%2F%207.42a-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![DeepSeek Harness Плагин](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20Plugin&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![Лицензия: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-d6b46a.svg)](LICENSE)

[**Возможности**](#что-показывает-dota2ai) · [**Реальный матч (`#9100904020`)**](#один-реальный-матч-от-dem-до-вывода) · [**4 способа использования**](#четыре-способа-использовать-dota2ai) · [**Как это работает**](#как-это-работает-и-инженерные-гарантии) · [**Запуск и разработка**](#локальный-запуск-и-разработка) · [**Контакты**](#открытый-код-обратная-связь-и-контакты) · [**English**](README.md) · [**简体中文**](README.zh-CN.md) · [**Español**](README.es.md)

</div>

---

**dota2.ai** — тренер по Dota 2, который разбирает повторы (`v173`). Спросите «Успевал ли я дать рёв в Фантомку?» или просто введите номер матча. У тренера есть **23 инструмента поиска**. Он может проверить пики, линии, экономику, предметы, способности и драки, а потом показать решения, которые стоит пересмотреть.

Сразу видны план на игру и важные решения игрока. Под шкалой времени ключевые моменты разобраны по порядку. Ссылка откроет выбранное заклинание, даже если два героя применили способности одновременно. Тренер может проверить перезарядку ультимейта в момент входа в драку, расстояние до союзников и что удалось забрать после боя.

Башня упала. Отходить или драться? Нажми на время сноса или первой смерти в драке. Если в журнале есть однозначная запись, повтор откроется в точный момент события. Выбери героя на карте, чтобы узнать, как далеко он был от тебя в эту секунду. В записи о сносе башни есть те же замеры. Проверь, кто начал, кому достались убийства, когда нажали БКБ и на кого использовали предмет. Нажатие телепорта ещё не означает, что герой прилетел.

## Посмотреть игру с тренером

1. На [главной](https://dota2.ai/?lang=ru) нажмите `/` и введите `9100904020 Я играл за Beastmaster, зачем отходить после вышки?` Подойдут и ссылки OpenDota, Dotabuff и STRATZ. Если вы не назвали своего героя, выберите его в списке. Одно упоминание Фантомки не переключит разбор на неё.
2. Задайте вопрос или начните с разбора тренера. Кнопка «Смотреть момент» возвращает к эпизоду. В разделе «Запись матча» можно проверить факты. Если известны источник и границы оглушения, сравните урон за полные секунды стана и первый урон после него. Неполные секунды учтены отдельно. Нажмите на время, чтобы вернуться к этому моменту на карте.
3. У тактической карты и 3D-реконструкции общие часы. Координаты записаны раз в секунду, время применения способностей и эффектов берётся из боевого журнала. По общей карте нельзя узнать, что видел игрок. Сайт может вырезать клип из клиента, только если для этого матча есть разрешённая к публикации обезличенная запись с синхронизированным временем. В 3D выберите применение способности, чтобы увидеть героя и цель. Выберите героя, чтобы следить за ним или открыть [локальную модель GLB с разрешением на использование](docs/REPLAY_DESK.md#local-models) в этой вкладке.
4. Откройте **Разбор и факты**, чтобы увидеть пики, график золота, драки и статистику. Ссылка на момент хранит только матч, героя, язык и время. При новом посещении диалог начинается заново. Закреплённые напоминания и недавние матчи остаются на устройстве.

**Сводка матча задерживается?** По ссылке с героем можно сразу посмотреть уже обработанный повтор. Если вы перемотали запись или включили 3D, разбор откроется с сохранением выбранного ракурса.

**Бесплатные разборы закончились?** Если повтор загружен, выберите применение ульта, смерть, убийство, разрушение здания или гибель Рошана и посмотрите по пять секунд до и после события. Для вопросов действует отдельный лимит. Если он исчерпан, можно посмотреть момент, о котором вы спросили, или нажать на событие, чтобы остановить повтор точно на нём. При повторной отправке вопроса сохраняются исходные герой и время. Если время следующей попытки известно, оно указано по местному времени. Автоматической отправки нет.

Если повтор недоступен, можно выбрать разбор по данным OpenDota. По одной итоговой таблице нельзя восстановить маршрут, возможность нажать способность или время ухода с линии.

### Начать с игрока

Выберите «Код друга», чтобы посмотреть открытые матчи. На вопрос «Я часто начинаю драку слишком рано?» тренер сможет подобрать подходящие стандартные игры и попробовать получить до двух недостающих повторов за один запрос. Он укажет, каких данных не хватило. Просмотр истории не привязывает аккаунт.

### Разбор PvE

Введите номер матча «Балагана безумия» или откройте [разбор PvE](https://dota2.ai/pve?lang=ru&tab=review). Выберите босса или смерть. Если есть запись, можно сверить снаряжение, гнёзда, источники прямого урона и защитные предметы. Доли в двух боях считаются от вашего прямого урона каждому боссу. Запись об убийстве сама по себе не указывает смертельную способность. Непроверенные данные помечены «значения уточняются».

В разделе [патча](https://dota2.ai/patch?lang=ru) видны изменения героев и предметов. В [сообществе](https://dota2.ai/community?lang=ru) обсуждают игру. В меню «Ещё» есть инструкция по подключению и статистика. Доступны светлая и тёмная темы на русском, английском, китайском и испанском.

## Когда союзники успевают дать урон за рёв?

В репозитории есть [матч 9100904020 за Beastmaster](https://dota2.ai/r/9100904020?hero=beastmaster&lang=ru). Поставьте игру на паузу до инициации.

- **25:06** Упала верхняя Т2. Свен внизу, Скай уже отдал ульт. Бистмастер может сказать «Забираем вышку и уходим. Оставлю рёв, чтобы прикрыть Зомби». Прикрывать отход и оставаться драться — два разных решения.
- **27:21** Свен начинает телепорт. В **27:27** рёв проходит сквозь БКБ Фантомки, но она прыгает на Ская раньше, чем влетает Свен. Для убийства рёв дали рано. Свен мог попросить дождаться блинка в начале телепорта, пока Скай ещё не потратил Атос.
- **33:27** Бистмастер даёт рёв в Акса, Скай добавляет ульт, Акс погибает. Сейчас урон успевают внести. Если всегда беречь рёв для Фантомки, такая возможность пропадёт.
- **41:55** Сравните прыжок и баш. По координатам раз в секунду нельзя установить точный кадр, когда можно было нажать рёв.

Локальный пример использует подготовленные ответы, настоящие запросы к повтору и проверку фактов. Ключ модели не нужен.

~~~sh
npm ci
npm run build
npm run preview:coach
~~~

Откройте [локальный сайт](http://127.0.0.1:4180/?lang=ru) и введите `9100904020 Я играл за Beastmaster`. Посмотрите [момент на 15:40 за Night Stalker и Slark](http://127.0.0.1:4180/r/9080127650?hero=night_stalker&lang=ru&t=940). Для PvE попробуйте `9142103400 Я играл за Sniper`. Подробнее о [воспроизведении и клипах](docs/REPLAY_DESK.md) и [проверке качества](evals/coach/README.md).

---

## Как это работает и инженерные гарантии

<img src="docs/assets/architecture.ru.svg" alt="Архитектура dota2.ai: .dem-реплей Valve/Perfect World сжимается в ~250 КБ трассу, исследуется через 23 инструмента поиска, проходит кодовый шлюз verifyReview и рендерится как пересчитанные карточки доказательств" width="100%">

1. **Трасса реплея (`packages/review-engine/src/trace`)**: `.dem`-файлы Valve / Perfect World преобразуются в компактную колоночную трассу (1 Гц позиции, касты, лог боя, смерти, драки, объекты, варды, тайминги предметов + сигналы Trace v5/v6: слоты 16/17 нейтральных предметов, модификаторы Break/Anti-Heal/Save, смоки, Терзатель, сбитые ТП и `exposed_to_enemy` при `extractor.visibility_verified === true`) и всегда читаются через `linkHeroNames`.
2. **23 инструмента фактов и механик (`lib/agent`)**: инструменты возвращают факты, справочник механик и явные `gaps`, а решение о главной причине принимает сама модель (без жёстко зашитых правил сборки или вины); обзор матча (`match_brief`) передаётся сразу на первом шаге. В `v137` фильтрация базы механик по снимку способностей и предметов патча сохраняет рабочие контрмеханики на более ранних патчах (`7.41f`) без галлюцинаций новых способностей.
3. **Кодовая проверка (`lib/agent/review/verify.js`)**: каждая метка времени, число, доля покупок и `ref` сверяются с реальными ответами инструментов этого запуска; неподтверждённый текст удаляется. **Неизвестно — это не `false`** (`null` + `gaps`), **догадки о тумане войны/вижне отклоняются**, а **все карточки доказательств и 2D-повторы пересчитываются напрямую из трассы** (`lib/agent/evidence.js`).
4. **Компилируемая база механик и рубрики оценки**: база активных механик проверяется через `node scripts/kb-compile.mjs --check`, а качество разборов контролируется прогонами `scripts/eval-run.mjs` и `scripts/eval-review.mjs`.

<details>
<summary><b>Посмотреть все 23 инструмента поиска</b></summary>

| Область | Инструменты |
| --- | --- |
| Весь матч и макро | `decision_points`, `economy_and_tempo`, `siege_report`, `roshan_report`, `macro_report` |
| Драки, смерти и варды | `fight_report`, `fight_timeline`, `game_state`, `death_context`, `save_report`, `ward_report` |
| Способности и предметы | `ability_audit`, `skill_build`, `immunity_windows`, `item_analysis`, `power_spikes` |
| Драфт и лайнинг | `draft_and_timing`, `lane_report` |
| События, расстояние между героями и доход по источникам | `replay_query` |
| Данные патча, механики и ориентиры | `match_patch_data`, `mechanics_lookup`, `match_baselines` |
| Веб-поиск (только чтение, без цитирования) | `web_search` |

</details>

> **Сколько длится разбор?** На DeepSeek 4.1 Flash разбор занимает **~2–3 минуты** (~45–60 с на скачивание и разбор реплея, ~60–90 с на глубокий анализ и текст). Рекомендуем запускать безлимитные разборы в **DeepSeek Harness (DSH)** на своей модели или подключить свой API-ключ в браузере (BYOK: **DeepSeek, OpenRouter, SiliconFlow, Zhipu GLM, Moonshot Kimi, Alibaba Qwen**). Если проверенный разбор актуальной версии уже существует на другом языке, переключение языка использует быстрый путь перевода и строгой повторной проверки.

---

## Четыре способа использовать dota2.ai

Единый движок работает на четырёх платформах на **русском (`ru`), английском (`en`), китайском (`zh`) и испанском (`es`)**:

| Платформа | Для чего подходит | Настройка | API Key | Лимиты |
| --- | --- | --- | --- | --- |
| **[1. DeepSeek Harness Desktop](#2-deepseek-harness-desktop-qianhaoqdsh-dota2ai)** *(Рекомендуется)* | Безлимитные приватные разборы и полный UI | Установить приложение + 1 фраза | Ваша модель в DSH | **Без лимитов**, локально |
| **[2. Веб (`dota2.ai`)](https://dota2.ai/?lang=ru)** | Мгновенный разбор в браузере и постер PNG | Вставить ID матча, ссылку или код друга | Не нужен (или свой BYOK-ключ: DeepSeek / OpenRouter / SiliconFlow / GLM / Kimi / Qwen) | Дневной лимит бесплатных разборов на сайте. Для своего ключа действуют цены и ограничения вашего провайдера. |
| **[3. MCP-сервер (`dota2.ai/mcp`)](#3-mcp-сервер-claude-code-claude-desktop-codex-gemini-cli-cursor-vs-code)** | ИИ-помощники, IDE и Grok Bot | 1 команда или 1 клик | Не нужен | Общий дневной лимит |
| **[4. CLI (`packages/cli`) и HTTP API](#4-cli-packagescli-и-http-api)** | Скрипты и офлайн-вики Dota 2 (`<5 мс`) | Клон репозитория + `npm ci` | Не нужен | Лимит на клиента |

### 1. Веб (`https://dota2.ai`)

На [сайте](https://dota2.ai/?lang=ru) вставьте номер матча, ссылку или код друга. В той же строке можно добавить вопрос. Выберите героя, задавайте уточнения, смотрите эпизоды или поделитесь полным отчётом.

### 2. DeepSeek Harness Desktop (`@qianhaoq/dsh-dota2ai`)

Запускайте полный встроенный интерфейс `dota2.ai` и **12 локальных инструментов DSH** внутри **[DeepSeek Harness](https://www.deepseek.com/harness/)** со своим ключом DeepSeek API — **без терминала, без очередей, без дневного лимита и с приватным локальным кэшем (`$DSH_HOME/dota2ai`)**:

1. **Скачайте и откройте [DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) и добавьте свой **DeepSeek API Key**.
2. **Отправьте одно сообщение** в чат (автоматически установит `@qianhaoq/dsh-dota2ai` из npm / npmmirror):
   ```text
   Установи плагин dota2.ai для разбора реплеев Dota 2 @qianhaoq/dsh-dota2ai в текущий профиль десктопного приложения, затем подскажи, как открыть dota2.ai в левой боковой панели.
   ```
3. **Нажмите `dota2.ai` в левой панели**, чтобы открыть полную страницу разбора — или напишите в чате: *«Разбери мой матч Dota 2 9100904020 — я играл на Beastmaster.»* Карточки инструментов в чате отображают превью базы механик (с бейджами патча и исправленных конфликтов), вердикты Player Coach (`#player-coach`) и переходы на `/patch` и `/r/:matchId`.

<details>
<summary><b>Установка на Linux / CLI (<code>dsh web</code>) и 12 локальных инструментов DSH</b></summary>

Требуется **Node 24.9+** и DSH `0.2.x`:

```sh
npm install -g pnpm @deepseek-ai/dsh@0.2.2-rc.5
dsh plugin --profile web add @qianhaoq/dsh-dota2ai
DEEPSEEK_API_KEY=sk-... dsh web
```

Локальный кэш `$DSH_HOME/dota2ai` и 12 инструментов ([`packages/dsh`](packages/dsh/README.md)): `dota2ai_replay_review`, `dota2ai_recent_matches`, `dota2ai_match_scoreboard`, `dota2ai_replay_ask`, `dota2ai_hero_matchup`, `dota2ai_wiki_lookup`, `dota2ai_mechanics_lookup`, `dota2ai_player_history`, `dota2ai_player_trends`, `dota2ai_player_coach` (разбор формы и серий поражений по 30 стандартным PvP-матчам), `dota2ai_patch_advisor` и `dota2ai_pve_coach` (тренер PvE «Балаган безумия» N5 0→1 и живой разбор `.dem`-реплеев). Встроенный интерфейс DSH поддерживает потоковый SSE наравне с вебом: чат по матчу, пати-разбор (`/api/agent/:id/team-audit/stream`), шаги инструментов Player Coach (`/api/agent/players/:id/coach`), советник по патчу (`/api/patch/chat` с `turn_manifest`) и PvE-тренер (`/api/pve/chat`).

**Опция цифрового героя-тренера (`coach`):** чат по матчу (`/api/agent/:matchId/chat`), PvE-чат (`/api/pve/chat`), Player Coach (`/api/agent/players/:id/coach`), MCP `replay_ask`, встроенные RPC и нативные инструменты DSH (`dota2ai_replay_ask`, `dota2ai_player_coach`, `dota2ai_pve_coach`) принимают необязательный параметр `coach` — одного из 6 фирменных героев-наставников (`axe`, `invoker`, `crystal_maiden`, `legion_commander`, `oracle`, `gyrocopter`) или `played_hero` (динамически говорит от лица героя, которым вы сыграли в этом матче — все 128 героев). При отсутствии параметра или некорректном значении используется стандартный нейтральный промпт тренера с неизменной строгой проверкой фактов (`verifyText` / `verifyMidwayReply` / `verifyPlayerDiagnosis`). Выбор наставника и закреплённые цели на следующий матч хранятся строго локально (`dota2ai.heroCoach.v1`) и отображаются на главной, в кабинете и в Player Coach.

**Обработка сбоев и диагностика:** интерфейс разбора разделяет временные сбои модели/сети (для них сохраняется кнопка **Повторить**) и неповторяемые внутренние ошибки (`internal_error`, где кнопка **Повторить** скрыта, так как повтор не исправит локальный сбой). В DeepSeek Harness внутренние ошибки записывают очищенную от секретов и путей домашнего каталога диагностику, а также числовые тайминги вызовов LLM в логи хоста DSH, и подсказывают проверить логи или обновить плагин `@qianhaoq/dsh-dota2ai`. Инструмент `dota2ai_player_coach` допускает до **240 с** ожидания для многошагового анализа матчей и медленных моделей рассуждений, а `dota2ai_replay_review` немедленно реагирует на отмену.

</details>

### 3. MCP-сервер (Claude Code, Claude Desktop, Codex, Gemini CLI, Cursor, VS Code)

Удалённый Streamable HTTP-сервер **`https://dota2.ai/mcp`** с **7 инструментами** (`replay_review`, `recent_matches`, `match_scoreboard`, `replay_ask`, `hero_matchup`, `wiki_lookup`, `mechanics_lookup`). Инструменты только для чтения и кэшированные разборы остаются доступны между доменами; запуск парсинга реплеев, новых разборов и `replay_ask` отклоняет сторонние браузерные заголовки `Origin` (небраузерные MCP-клиенты, тот же домен и `localhost` разрешены):

| Клиент | Подключение |
| --- | --- |
| **Claude Code** | `claude mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Claude Desktop (Custom Connector)** | Откройте **Settings → Connectors → Add custom connector** и вставьте `https://dota2.ai/mcp` |
| **Codex** | `codex mcp add dota2ai --url https://dota2.ai/mcp` |
| **Gemini CLI** | `gemini mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Cursor** | [Установить в Cursor в 1 клик](https://cursor.com/en/install-mcp?name=dota2ai&config=eyJ1cmwiOiJodHRwczovL2RvdGEyLmFpL21jcCJ9) или добавьте `{"mcpServers":{"dota2ai":{"url":"https://dota2.ai/mcp"}}}` в `~/.cursor/mcp.json` |
| **VS Code** | `code --add-mcp '{"name":"dota2ai","type":"http","url":"https://dota2.ai/mcp"}'` |

<details>
<summary><b>Локальный stdio для Claude Desktop (<code>packages/mcp</code>)</b></summary>

После клонирования репозитория и `npm ci` добавьте в `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "dota2ai": {
      "command": "node",
      "args": ["/abs/path/to/dota2.ai/packages/mcp/bin/dota2ai-mcp.js"]
    }
  }
}
```

</details>

Нет MCP-клиента? Передайте любому веб-агенту **[`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt)**.

Выделенный канал Grok Bot: при настройке `GROK_CHANNEL_SECRET` (заголовок `X-Dota2ai-Channel-Secret` или `Authorization: Bearer <secret>`, без передачи в URL) и `GROK_CHANNEL_REVIEW_DAILY_MAX` / `GROK_CHANNEL_CHAT_DAILY_MAX` запросы Grok Bot к `/mcp` получают собственную дневную квоту вместо общего лимита 2/день на один исходящий IP (глобальные лимиты сайта сохраняются), а `/stats` учитывает их в отдельном канале `grok`.

### 4. CLI (`packages/cli`) и HTTP API

CLI запускается из клона репозитория (пока не опубликован в npm), поддерживает `--lang en|zh|ru|es` и `--json` во всех командах и включает **офлайн-вики Dota 2 (`<5 мс`)**:

```bash
git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai && npm ci

node packages/cli/bin/dota2ai.js recent <код-друга-или-ссылка> --lang ru
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang ru
node packages/cli/bin/dota2ai.js ask 9091400302 --hero tidehunter "Почему мы проиграли драку на 25:00?" --lang ru
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend --lang ru
node packages/cli/bin/dota2ai.js prepare 9091400302 --dem /path/to/9091400302.dem
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang ru --json
node packages/cli/bin/dota2ai.js trace
```

Полный список команд (`recent`, `scoreboard`, `ask`, `matchup`, `prepare`, `wiki`, `trace`) см. в [`packages/cli`](packages/cli/README.md), публичный HTTP API — в [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt).

Для последовательной проверки релиза используйте `POST /api/agent/:matchId/review/guarded` с обычными параметрами и квотами. Перед каждым новым разбором сервер проверяет у провайдера, что средств хватит с запасом сверх резерва. Если проверка не удалась, остановите прогон. Готовый разбор читается без вызова модели.

---

## Локальный запуск и разработка

Требуется **Node 20.10+**.

```bash
npm ci
cp .env.example .env                     # Экспортируйте переменные в shell; server.js сам .env не читает
npm run start:dev                        # Vite (:5173) + Express (:8080)
npm test                                 # Полный набор тестов Vitest
npm run build                            # Сборка продакшн-версии
```

```text
lib/agent/                        Агент разбора: цикл, 23 инструмента, verifyReview, доказательства, пати-разбор, чат
lib/data/                         Снимки констант 7.40–7.42a, база механик KB, офлайн-вики Dota 2
lib/upstream/                     Клиенты данных (OpenDota, STRATZ, Steam Web API, Steam GC, odota/parser)
packages/review-engine/src/trace  Построитель колоночной трассы реплея и примитивы запросов
src/agent/, src/coach/, src/studio/, src/patch/, src/developers/, src/community/, src/stats/, src/user/  Obsidian Forge MatchStudio, Copilot с 0-й сек., /patch, /developers, /community и /stats, постер PNG, локальное хранилище
packages/dsh/, packages/mcp/      Плагин DeepSeek Harness и MCP-сервер (Streamable HTTP / stdio)
packages/cli/                     Онлайн/офлайн CLI, поиск по вики и инспектор трасс
server.js                         Сервер Express
```

Проверка перед PR:

```bash
npx tsc --noEmit && npx tsc -p packages/review-engine/tsconfig.json --noEmit && node --check server.js && node scripts/kb-compile.mjs --check && npm run build && npm test
```

Подробная документация: [`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md), [`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md).

---

## Благодарности

Спасибо открытому сообществу данных и разработчикам экосистемы Dota 2:

- **[OpenDota](https://www.opendota.com/)** (`odota/dotaconstants`, `odota/parser`) — метаданные матчей, адреса реплеев, константы и про-статистика.
- **[STRATZ](https://stratz.com/)** — ранговые матчапы, тайминги предметов по позициям и динамика меты.
- **[DOTA2 刀塔百科 (`wiki.dota2.com.cn`)](https://wiki.dota2.com.cn/)** — справочник механик и взаимодействий Dota 2 на китайском языке.
- **[Valve Corporation](https://www.dota2.com/) и [Perfect World](https://www.dota2.com.cn/)** — официальные патчноуты, серверы `.dem`-реплеев и Steam CDN.
- **[Dotabuff Open Source](https://github.com/dotabuff)** (`manta`, `d2vpkr`) и **[SteamDatabase](https://steamdb.info/)** — парсер Source 2 `.dem` и покоммитные снимки игровых скриптов.

---

## Открытый код, обратная связь и контакты

- **Репозиторий GitHub**: [https://github.com/qianhaoq/dota2.ai](https://github.com/qianhaoq/dota2.ai)
- **Баги и предложения**: [https://github.com/qianhaoq/dota2.ai/issues](https://github.com/qianhaoq/dota2.ai/issues)
- **X (новости и ЛС)**: [https://x.com/kilocean](https://x.com/kilocean)
- **Email**: [qianhao1229@gmail.com](mailto:qianhao1229@gmail.com)
- **Лицензия**: [Apache-2.0](LICENSE) — можно свободно использовать, изменять, разворачивать у себя и создавать производные продукты, в том числе коммерческие; сохраняйте текст лицензии и файл [NOTICE](NOTICE). Игровой контент Valve и прочие сторонние данные, перечисленные в `NOTICE`, под лицензию не подпадают.

<sub>Фанатский проект, не аффилированный и не одобренный Valve Corporation или Perfect World. Dota, Dota 2 и Steam являются товарными знаками Valve Corporation.</sub>
