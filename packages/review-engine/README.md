# @dota2ai/review-engine

Pure replay-trace and match-data engine shared as an ESM workspace package. No network requests, clocks, or credentials are required.

## Exports (`src/index.js`)

- `matchParse.js` — scoreboard / match metadata parsing helpers (`parseMatchId` in `parseMatchId.js`).
- `heroNamesMap.js` & `staticHeroes.js` — offline hero ID/name/slug tables backed by `data/static-heroes.json` (live metadata takes precedence when supplied).
- `trace/` — Trace v5 builder (`buildTrace`, `linkHeroNames`), low-level state/query primitives (`stateAt`, `realDeaths`, `sieges`, `observedWaveFrontsAt`), and deterministic replay query tools (`matchOverview`, `deathContext`, `abilityAudit`, `immunityWindows`, `laneSummary`, `heroTimeline`, `tempoReport`, `fightBreakdown`, `objectiveWindow`, `findEvents`, `runTraceTool`).
- `value/` — win-probability model helpers (`winProb.js`, `fromTrace.js`, `wp.v1.json`) calibrated offline from the replay corpus.

## Key Invariants

- **Unknown stays `null` or a `gaps` entry** — missing trace fields or unsampled windows are never coerced to `0`, `false`, or `[]`.
- **Always read stored traces through `linkHeroNames`** so hero casts, deaths, and damage resolve cleanly.
- **Player-side perspective** — when `ctx.hero` is supplied, tool outputs speak from the player's side (`me`, `ally`, `enemy`, `my_team`).

## Commands

```bash
npm run typecheck -w @dota2ai/review-engine   # Check JavaScript with tsc --noEmit
npm run build:types -w @dota2ai/review-engine # Emit .d.ts declarations to dist/
npm test -w @dota2ai/review-engine            # Run review-engine Vitest suite
```
