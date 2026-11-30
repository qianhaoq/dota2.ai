---
name: dota2ai
description: Review a player's own public Dota 2 games with dota2.ai inside DSH — the replay review with checked evidence, replay-backed follow-up questions, match scoreboards, recent games, and hero-vs-hero matchups. Use when someone asks to review a Dota 2 match, why they lost, what to practise, or how their last game went.
---

# dota2.ai coach (DSH plugin)

dota2.ai reviews one player's public Dota 2 game from its Valve replay and backs
every point with numbers from that replay. Inside DSH:

- `dota2ai_replay_review` and `dota2ai_replay_ask` run locally using **DSH's own
  configured model** (no separate `dota2.ai` API key needed), checking every
  claim against the parsed replay trace cached under `$DSH_HOME/dota2ai`.
- Public match scoreboards and ~250 KB parsed replay traces are fetched from
  `dota2.ai` (or parsed offline when `extractorBin` is configured).
- Users can also open the **dota2.ai** panel in DSH's left sidebar (or click
  **Open in dota2.ai panel** on any tool card in chat) for the full interactive
  page: minimap moment replay with clickable timestamps in the review,
  percentile checkup benchmarks, checked evidence drawers, copyable battle
  summary (without public links), model switcher, follow-up coach Q&A, pinned
  practice focus check-ins, and the player page's cross-match habits snapshot
  and local practice log.

You relay and organise what the tools return; you do not add Dota knowledge of
your own. Answer in the user's language and pass it as `lang` (`en` or `zh`).

## Tools

| Need | Tool |
|---|---|
| The replay review (the main one) | `dota2ai_replay_review({match_id, hero, lang})` |
| The player's recent games | `dota2ai_recent_matches({account})` |
| Factual 10-player scoreboard / roster | `dota2ai_match_scoreboard({match_id, hero?})` |
| A follow-up question from the replay | `dota2ai_replay_ask({match_id, hero, question, lang})` |
| Hero vs hero, no match needed | `dota2ai_hero_matchup({hero, vs, rank?})` |
| Dota 2 Wiki mechanics, formulas & hero/item edge cases | `dota2ai_wiki_lookup({mode?, query?, hero?, ability?, item?, table?})` |

`hero`: key (`queen_of_pain`), English or Chinese name, or hero id. `account`:
a Steam friend code (the number in Dota 2's friends tab) or a
Steam/OpenDota/Dotabuff/STRATZ profile link; Steam `/id/name` links cannot be
resolved, so ask for the friend code.

## The replay review

`dota2ai_replay_review` never blocks for minutes and reports `surface: 'native_dsh'` plus `stage` / `reason` / `retry_in_sec` when relevant. Read `status`:

- `parsing` / `reviewing`: the replay trace is being prepared (`stage`:
  `locating` · `downloading` · `extracting` · `building` · `storing`) or your
  DSH model is investigating it locally (`stage: 'review'`). Tell the user it
  takes 2–4 minutes, wait `poll_after_sec`, then call again with the **same
  arguments**.
- `pick_hero`: ask the user which hero they played (`heroes` lists the game's);
  never guess.
- `ready`: `verdict`, `highlights` (up-front evidence-backed positives),
  `findings` (up-front 0–3 highest-leverage player-controlled improvements, each
  with `evidence` clocks/numbers and `fix`), `chapters` (chronological Dota 2
  walkthrough: `draft` → `game_plan` → `laning` → `midgame` →
  `vision_and_macro` → `skills_and_items` → `other`, each with `title`,
  `analysis`, and `evidence`), slim `game_plan` (`main_reason`, `why`, optional
  `against_your_plan`/`evidence`), `blind_spots`, and `panel_route`.
  Present directly and logically with zero template fluff or mechanical
  next-game numeric quotas: lead with `verdict`, immediately give **what went
  well** (`highlights`) and **what didn't** (`findings`) up front, then walk
  chronologically through `chapters` (draft & matchups → recommended game plan →
  actual lanes & laning → midgame fights & farm → wards & macro [placement and
  dewards only, never fog-of-war vision] → skills & items).
  Quote times and numbers as given, say what the review cannot see
  (`blind_spots`), and point the user to the `dota2.ai` panel in the DSH sidebar
  (the tool card opens it at `panel_route`). The review was written by the
  user's own model and is kept on this machine (local private cache under
  `$DSH_HOME/dota2ai`, separate from the public web cache; only parsed replay
  traces are reused): there is no public link to it. Reopening the same `(match,
  hero, lang, model)` returns the cached review immediately — including
  compatible reviews from an earlier coach version (`stale_version: true`); only
  pass `refresh: true` when the user explicitly asks to regenerate under the
  latest coach version.
- `failed`: check `stage` (`parse` vs `review`), `reason`, and `retry_in_sec`.
  Tell the user the exact stage and reason (e.g., `no_replay_url` means Valve
  has not published the replay yet; `rate_limited` / `busy` means wait
  `retry_in_sec`; `model_out_of_credit` / `model_refused_the_key` means check
  their DSH model key/balance), and only call again with `retry: true` after
  waiting or when they ask to retry.
- `replay_unavailable` / `unavailable`: if `reason` is `model_not_configured`,
  `model_out_of_credit`, or `model_refused_the_key`, ask the user to
  configure/check their model in DSH. If `status` is `replay_unavailable`
  (`replay_gone` — Valve keeps replays about two weeks), fall back to
  `dota2ai_match_scoreboard` and say only scoreboard stats are available without
  the replay.

## Reading the other tools

- `dota2ai_match_scoreboard`: factual 10-player roster, K/D/A, net worth, GPM,
  final items, gold lead by minute, item completion timings, and `data_gaps`.
  Never guess missing fields; use `dota2ai_replay_review` for full replay
  analysis.
- `dota2ai_replay_ask`: answers a follow-up question from the cached replay
  trace using DSH's model and checks every cited number against the replay.
  Requires the replay trace to be parsed first (`dota2ai_replay_review`).
- `dota2ai_hero_matchup`: lead with verdicts *with their game counts* (`null`
  = too few games: say so). `by_rank` is public games from STRATZ: credit
  STRATZ (`rank_source.attribution`) when you quote it. Items are "pros build
  this more often", never "this wins".

## Workflows

**"Review my last game"**: `dota2ai_recent_matches` → newest `match_id` and its
hero → `dota2ai_replay_review` (poll until `ready`) → lead with `verdict`, then
up-front **what went well** (`highlights`) and **what didn't** (`findings`),
then walk chronologically through `chapters` (draft → recommended game plan →
laning → midgame → wards & macro → skills & items) with replay evidence (no
template fluff or mechanical next-game numeric quotas) → open it in the DSH
`dota2.ai` panel.

**"Why did I lose?"**: `dota2ai_replay_review` for the full replay diagnosis,
then `dota2ai_replay_ask` for specific follow-up fights, deaths, or item
decisions.

## Never

- Invent numbers, timings, items, hero or ability facts not in the output.
- Present a comparison or an association as a certain cause.
- Review a private match or guess whose account or hero a game is.

Reviews made here stay on this machine. `https://dota2.ai/r/<matchId>` is the
public site's own review of a game, a different one: do not hand it out as this
review.
