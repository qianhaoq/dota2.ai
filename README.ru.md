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

**dota2.ai** — AI-тренер нового поколения по реплеям Dota 2 (`v165`). Вместо догадок по итоговому KDA он скачивает и разбирает ваш реальный **`.dem`-реплей** Valve / Perfect World, вызывает **23 инструмента поиска** вместе с точной базой механик патча и **проверяет кодом каждую метку времени, число и ссылку**, чтобы показать **что именно пошло не так в ЭТОЙ игре и как сыграть и собраться на победу** — на **русском, английском, китайском и испанском языках**.

---

## Что показывает dota2.ai

Раздел [**«Балаган безумия» · Король кукол (N5)**](https://dota2.ai/pve?lang=ru) находится вверху главной страницы над поиском или личной панелью. Выберите героя из 31 по сложности освоения. Пройденные герои отмечаются на этом устройстве.

- **Выбор сборки.** Переключайте стартовые сувениры [Troll Warlord](https://dota2.ai/pve?lang=ru&hero=troll_warlord), чтобы сравнить тактику, порядок усилений, бонусы разной редкости и предметы. У каждого из 184 сувениров над советом приведено описание из самой игры. В разделе **«Подробнее»** — его значения, прибавки каждого усиления сувенира по редкости, перезарядка, если она указана в игре, способность, доступная с 1-го уровня, и герои, которым он может выпасть. Можно сравнить выпавшие сувениры, открыть описания всего набора сразу и искать рецепты по компонентам. [Планировщик](https://dota2.ai/pve?lang=ru&hero=sniper&tab=points) объясняет возрождение, покупки и распределение очков до забега с учётом героя, бюджета и цели. Значения следуют файлам игры: ежедневная задача переводит их на последнее обновление Valve, а там, где изменение сначала должен прочитать человек (переписанное описание, усиление с изменённой структурой значений), страница показывает английский текст игры или название усиления с пометкой **«значения уточняются»**, а не старое число.
- **Тактика по этапам.** Выберите [комнату](https://dota2.ai/pve?lang=ru&room=combat_11_primal_beast), одного из шести боссов или [одну из восьми атак в финале и на бис](https://dota2.ai/pve?lang=ru&hero=sniper&move=rescue). Узнайте, когда применить BKB, Eul’s, Blink или Force Staff. Для [удара Sven](https://dota2.ai/pve?lang=ru&boss=sven&attack=cleave) можно ввести здоровье и процент физической защиты и оценить урон.
- **Примеры и разбор.** У каждого героя есть проверенная победа на N5. Посмотрите стартовый сувенир, первые шесть улучшений способностей, время покупок, предметы и усиления к началу трёх боёв с боссами. Задавайте вопросы потоковому AI-тренеру по PvE с быстрыми диагностическими подсказками (12 проверенных кодом инструментов поиска, плана прохождения 0→1, расчёта выживаемости на N5, синергии отряда, распределения очков и живого аудита `.dem`-реплея по боссам, смертям и всем 4 игрокам), добавляйте до 3 союзников для разбора состава или разбирайте забег на четверых по номеру матча, описанию либо через живой разбор/загрузку `.dem`-файла (подтверждённая сложность, гнёзда и штрафы, аудит 4 героев, смерти с готовыми сейвами и глубокий ИИ-разбор в 1 клик). Дополнительные советы можно развернуть. В [разборе за Снайпера](https://dota2.ai/pve?lang=ru&tab=review&hero=sniper&match=9142103400) выберите второго босса и нажмите на скипетр, чтобы увидеть усиления на 21:22. Если тренер ссылается на проверенную запись экипировки, предметы можно изучить и в ответе. Метка N5 появляется при точном совпадении с проверенной записью. В остальных случаях укажите сложность вручную. В [новостях](https://dota2.ai/pve?lang=ru&tab=updates) обновляются объявления Valve, видео, недавние победы и частота выбора по всем сложностям вместе. [Источники и обновление](docs/MIDWAY.md).
- **Начните со своих забегов.** Введите код друга Steam на [вкладке разбора](https://dota2.ai/pve?lang=ru&tab=review): страница покажет все ваши забеги из открытых данных (герой, результат, длительность, смерти). Герои, которыми вы играли, но ещё не побеждали, идут первыми и отмечены счётом в списке героев; последнее поражение открывается в разборе одним нажатием. В открытых данных нет сложности, поэтому победа из списка не отмечает прохождение N5; код хранится только на вашем устройстве.
- **Что побеждает на N5.** Под двумя рекомендованными стартами героя откройте [выборку N5](https://dota2.ai/pve?lang=ru&hero=axe): сколько забегов N5 началось с каждого стартового сувенира и сколько из них выиграно. У каждой строки своё число забегов, а процент выделен, только если отличается от общего процента героя больше, чем даёт случайность. Тренер получает ту же таблицу и цитирует её вместе с размером выборки; это ориентир, а не правило.
- **Какие герои трудны для всех.** В «Моих забегах» рядом с героем, которым вы ещё не побеждали, показан его общий процент на N5: доля забегов N5, выигранных командами с этим героем. Тренер получает ту же таблицу для состава или для всех 31 героя рядом с уровнем исполнения из гайда, который описывает требовательность героя и не совпадает с процентом побед.
- **Кто вас убил — под именем из игры.** В разборе забега враг, который вас убил, его способность и ваши предметы названы так, как в игре (Попрыгун, а не `frog melee creep`): на вашем языке там, где у Valve есть перевод, и по-английски там, где его нет. Ключ, у которого в файлах игры нет имени, показывается как есть.

Интерфейс **Obsidian Forge** с динамической OKLCH-подсветкой всех **128 героев** и настоящими иконками героев, предметов и способностей Valve:

- **Сфокусированная главная, форум сообщества и монитор использования**: быстрая главная `/` с интерактивным 2D-демо без сети и карточками подключения **MCP / CLI / DeepSeek Harness**, отдельные маршруты `/patch`, `/developers`, `/community` (анонимные обсуждения без входа с привязкой ID матча и героя) и `/stats` (публичная панель без PII с просмотрами, вызовами, уникальными пользователями и DAU по Web, BYOK, DSH, Remote/Local MCP, CLI и HTTP API), **живой Copilot с 0-й секунды** и **переключатель всех 10 героев в 1 клик**.
- **Адаптивный вердикт, прогрессивное раскрытие и план действий (`v165`)**: главный вывод с автоподбором кегля для длинных формулировок и кликабельными таймингами, 3D-рендер героя и 6 предметов с минутами сборки; полноширинный 2-колоночный **план на победу** (`Когда` / `Что делать` + иконки предметов на виду, подробное `Почему это работает` под спойлером), компактные сильные стороны и 3-колоночный `tempo_check` со сворачиваемыми второстепенными записями, полноширинный сворачиваемый таймлайн `story` (открыт по умолчанию без `tempo_check`) и **2-колоночная 2D-сцена Tactical Stage** с вопросами по клику.
- **Переломный момент, 3-вкладочный разбор и сигналы Trace v5/v6**: **график золота**, **лента драк**, вкладки **План 5 на 5 / 10 игроков и ориентиры / 1 Гц тактическая карта** и сигналы Trace v5/v6 (слоты 16/17 для нейтральных артефактов и зачарований, безусловные Break/Anti-Heal/Save модификаторы 7.40–7.42a, причинная телеметрия смоков, урон и Осколок Терзателя, сбитые ТП и подтверждённый флаг `exposed_to_enemy` строго при `extractor.visibility_verified === true`).
- **Межматчевый Player Coach (без PII), потоковый пати-разбор v4 и постер PNG**: диагностика до 30 стандартных PvP-матчей с разделением ролей (кор 1–3 vs саппорт 4–5) и планом побед (`dota2.ai/player-review@2`) с передачей фокуса в `/r/:matchId` без `accountId` в URL; **агентный SSE пати-разбор v4** (реплей `.dem` и резервный режим OpenDota), советник по патчу и экспорт **`1200×900` PNG-постера**.
- В `/community` при повторной отправке той же темы, ответа или голоса после сбоя сохраняется идентификатор операции. Если данные за выбранный период в `/stats` недоступны, появится сообщение об ошибке. Нажмите **Обновить**, чтобы повторить запрос. Воронка разборов на этой странице считает уникальные браузеры на каждом шаге (оценка по тем же эскизам без персональных данных, что и дневная аудитория) и показывает рядом число событий; в ней два новых шага: отказ из-за лимита или дневной квоты и возвращение в другой день. За дни до начала такого учёта показано только число событий: сколько было браузеров, неизвестно, и ноль не выводится. Два новых шага и страница события (`/pve`) тоже не показываются, а не выводятся нулём, пока не записан первый полный день.

---

## Один реальный матч: от `.dem` до вывода

Все данные ниже вычислены напрямую из реальной трассы в репозитории — **[Матч `#9100904020` (Beastmaster · Патч 7.42 · 42:31)](https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster)**:

- **Что скрывает таблица KDA**: **16 из 16 командных драк**, преимущество **+3 565 золота к 25:00**, Primal Roar сквозь BKB по Phantom Assassin на **27:27** (`3.4 с` оглушения → убийство на **27:38**) и чистая драка **1 в 3 на 33:23** — но Силы Тьмы проиграли на **42:31**.
- **Что доказали инструменты реплея** (`immunity_windows` в переломной драке `30:26–30:48`):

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

- **На `30:34`** PA нажала **7-секундный BKB** в `914` ед. от вас и нанесла **8 524 урона по героям**, пока единственный стан сквозь BKB был на перезарядке **66 с** (отдан в Necrophos за `9.1 с` до этого на `30:25`).
- **На `36:05`** (`death:beastmaster:9`) Beastmaster погиб с **2 915 HP** и готовым Primal Roar (3 смерти с доступным ультом; только **4 из 10** ультов попали по PA).
- **С `19:00` до `29:00`** (`window:beastmaster:2`) команда превратила в постройку лишь **1 из 6** выигранных драк (`22:57`), а Beastmaster закончил игру без Blink Dagger и Black King Bar.

> [!TIP]
> **Запустите это демо локально за 10 секунд — без API-ключей и без сети:**
> ```bash
> git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai
> npm ci && npm run build && npm run preview:mock
> # Откройте http://localhost:4180/r/9100904020?lang=ru&hero=beastmaster
> ```
> Или откройте онлайн: **[dota2.ai/r/9100904020?lang=ru&hero=beastmaster](https://dota2.ai/r/9100904020?lang=ru&hero=beastmaster)** и **[Матч `#9091400302` Tidehunter](https://dota2.ai/r/9091400302?lang=ru&hero=tidehunter)**.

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
| Детализация сырых записей | `replay_query` |
| Данные патча, механики и ориентиры | `match_patch_data`, `mechanics_lookup`, `match_baselines` |
| Веб-поиск (только чтение, без цитирования) | `web_search` |

</details>

> **Сколько длится разбор?** На основной модели Gemini 4 Neon разбор занимает **~5–6 минут** (~45–60 с на скачивание и разбор реплея, ~4–5 минут на глубокий анализ и текст; замер 310 с на 42-минутном матче), а при переключении на резервный DeepSeek — **~2 минуты** (~60–90 с на анализ и текст). Если проверенный разбор актуальной версии уже существует на другом языке, переключение языка использует быстрый путь перевода и строгой повторной проверки.

---

## Четыре способа использовать dota2.ai

Единый движок работает на четырёх платформах на **русском (`ru`), английском (`en`), китайском (`zh`) и испанском (`es`)**:

| Платформа | Для чего подходит | Настройка | API Key | Лимиты |
| --- | --- | --- | --- | --- |
| **[1. Веб (`dota2.ai`)](https://dota2.ai/?lang=ru)** | Мгновенный разбор в браузере и постер PNG | Вставить ID матча, ссылку или код друга | Не нужен (или свой BYOK-ключ DeepSeek в браузере) | 2 бесплатных разбора/день на сайте; **без лимита** со своим ключом |
| **[2. DeepSeek Harness Desktop](#2-deepseek-harness-desktop-qianhaoqdsh-dota2ai)** *(Рекомендуется)* | Безлимитные приватные разборы и полный UI | Установить приложение + 1 фраза | Ваш ключ | **Без лимитов**, локально |
| **[3. MCP-сервер (`dota2.ai/mcp`)](#3-mcp-сервер-claude-code-claude-desktop-codex-gemini-cli-cursor-vs-code)** | ИИ-помощники, IDE и Grok Bot | 1 команда или 1 клик | Не нужен | Общий дневной лимит |
| **[4. CLI (`packages/cli`) и HTTP API](#4-cli-packagescli-и-http-api)** | Скрипты и офлайн-вики Dota 2 (`<5 мс`) | Клон репозитория + `npm ci` | Не нужен | Лимит на клиента |

### 1. Веб (`https://dota2.ai`)

Откройте **[https://dota2.ai/?lang=ru](https://dota2.ai/?lang=ru)** и вставьте ID матча, ссылку OpenDota / Dotabuff / STRATZ или код друга Steam. Выберите героя, изучите 3-вкладочный MatchStudio с Copilot с 0-й секунды или сохраните тёмный боевой постер `1200×900` PNG.

### 2. DeepSeek Harness Desktop (`@qianhaoq/dsh-dota2ai`)

Запускайте полный встроенный интерфейс `dota2.ai` и **11 локальных инструментов DSH** внутри **[DeepSeek Harness](https://www.deepseek.com/harness/)** со своим ключом DeepSeek API — **без терминала, без очередей, без дневного лимита и с приватным локальным кэшем (`$DSH_HOME/dota2ai`)**:

1. **Скачайте и откройте [DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) и добавьте свой **DeepSeek API Key**.
2. **Отправьте одно сообщение** в чат (автоматически установит `@qianhaoq/dsh-dota2ai` из npm / npmmirror):
   ```text
   Установи плагин dota2.ai для разбора реплеев Dota 2 @qianhaoq/dsh-dota2ai в текущий профиль десктопного приложения, затем подскажи, как открыть dota2.ai в левой боковой панели.
   ```
3. **Нажмите `dota2.ai` в левой панели**, чтобы открыть полную страницу разбора — или напишите в чате: *«Разбери мой матч Dota 2 9100904020 — я играл на Beastmaster.»* Карточки инструментов в чате отображают превью базы механик (с бейджами патча и исправленных конфликтов), вердикты Player Coach (`#player-coach`) и переходы на `/patch` и `/r/:matchId`.

<details>
<summary><b>Установка на Linux / CLI (<code>dsh web</code>) и 11 локальных инструментов DSH</b></summary>

Требуется **Node 24.9+** и DSH `0.2.x`:

```sh
npm install -g pnpm @deepseek-ai/dsh@0.2.2-rc.5
dsh plugin --profile web add @qianhaoq/dsh-dota2ai
DEEPSEEK_API_KEY=sk-... dsh web
```

Локальный кэш `$DSH_HOME/dota2ai` и 12 инструментов ([`packages/dsh`](packages/dsh/README.md)): `dota2ai_replay_review`, `dota2ai_recent_matches`, `dota2ai_match_scoreboard`, `dota2ai_replay_ask`, `dota2ai_hero_matchup`, `dota2ai_wiki_lookup`, `dota2ai_mechanics_lookup`, `dota2ai_player_history`, `dota2ai_player_trends`, `dota2ai_player_coach` (разбор формы и серий поражений по 30 стандартным PvP-матчам), `dota2ai_patch_advisor` и `dota2ai_pve_coach` (тренер PvE «Балаган безумия» N5 0→1 и живой разбор `.dem`-реплеев). Встроенный интерфейс DSH поддерживает потоковый SSE наравне с вебом: чат по матчу, пати-разбор (`/api/agent/:id/team-audit/stream`), шаги инструментов Player Coach (`/api/agent/players/:id/coach`), советник по патчу (`/api/patch/chat` с `turn_manifest`) и PvE-тренер (`/api/pve/chat`).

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
