---
name: dota2-wiki
description: Look up exact Dota 2 game mechanics, formulas, dispel/debuff-immunity/Break/illusion rules, hero ability edge cases (127 heroes), active shop & neutral items, and embedded interaction tables from the offline DOTA2 刀塔百科 (wiki.dota2.com.cn) snapshot. Use during replay reviews or Q&A whenever a claim depends on exact Dota 2 mechanics or spell/item interaction edge cases.
---

# Dota 2 Wiki Progressive Lookup Skill

This skill gives review and Q&A agents fast (<5 ms), offline-first access to **DOTA2 刀塔百科** (`https://wiki.dota2.com.cn/`, 156 mechanisms + 77 visually transcribed formulas/flowcharts + 290 embedded interaction tables + 127 heroes' ability notes + 279 active shop/neutral/drop items).

## When to Use

Call this skill (via CLI `dota2ai wiki`, MCP `wiki_lookup`, DSH `dota2ai_wiki_lookup`, or inside `dota2.ai`'s review agent via `reference_lookup({ kind: "wiki", ... })`) **before asserting any non-obvious Dota 2 rule**, especially:

- **Damage settlement & negation**: armor/MR math, barriers vs lifesteal/Blink cancellation, Blade Mail pre-mitigation reflection, Mana Shield pre-armor order, HP Removal / No-Reflection flags.
- **Debuff Immunity & Dispels**: BKB vs pure/reflected damage, Basic vs Strong vs Death vs Debuff-Immunity dispels, which disables pierce BKB vs persist after BKB.
- **Break (`破坏`) & Passives**: which hero passives/innates are Break-immune (e.g., Mana Shield, Grow, Reincarnation, auto-cast orbs) or partially broken.
- **Illusions, Clones & Instant Attacks**: illusion damage/modifier inheritance, Tempest Double clonability, melee instant-attack miss distance, Item Potency (`物品威力`) stacking and illusion scaling.
- **Spell Block / Reflection / Sharing / Steal**: Linken's Sphere, Lotus Orb, Counterspell, Soulbind, and Rubick Spell Steal exceptions.
- **Hero & Item Edge Cases**: exact `skill_notes`, `skill_mechanism`, neutral treasure + enchantment combos, and recent patch items (e.g., `skypiercer`, `caduceus`, `consecrated_wraps`, `bloodthorn`, `nullifier`).

## Progressive Loading Workflow (Always 3 Layers)

Never dump giant raw JSON or multiple full tables into context. Always drill down progressively:

### Layer 1 — Search / Catalog (< 2 KB)
```sh
dota2ai wiki search "减益免疫" --json
dota2ai wiki search "damage order" --type mechanic --json
dota2ai wiki list categories --json
```
Or via tool: `wiki_lookup({ mode: "search", query: "break" })` / `reference_lookup({ kind: "wiki", query: "break" })`.

### Layer 2 — Read Focused Entry + Formulas + Jump Links (2–12 KB)
```sh
dota2ai wiki mechanic "伤害结算流程" --json          # includes transcribed formulas + related_links + tables index
dota2ai wiki mechanic "常用测试指令" --offset 22000  # continue reading truncated >22k-char articles by character offset
dota2ai wiki mechanic "strong dispel" --links       # auto-follows redirect stub -> 驱散
dota2ai wiki hero antimage --json                   # hero overview + ability mechanism summary
dota2ai wiki hero antimage --ability 闪烁 --json     # full skill_notes & effect tags for one ability
dota2ai wiki item black_king_bar --json             # stats, notes, shareability, Tempest Double, bound abilities
```

### Layer 3 — Drill Down into Embedded Tables or Follow Jump Links
Every mechanic entry lists `related_links` (jump links to related mechanics) and `tables` (`{ id, name, rows }`). Open only the table you need, filtered to the relevant hero(es):
```sh
dota2ai wiki table 1 --hero hoodwink --json
dota2ai wiki table 86 --offset 0 --limit 30 --json
```

## Freshness & Real-Time Fallback

- **Default (offline snapshot)**: reads the newer of `~/.dota2ai/wiki-cache/` and the bundled snapshot (<5 ms, deterministic, works offline).
- **Hotfix just landed?**:
  - Refresh local cache once: `dota2ai wiki sync`
  - Or fetch one live entry with automatic local fallback: `dota2ai wiki mechanic "物品威力" --live`

## Strict Guardrails (Never Violate)

1. **Patch discipline (`wiki_patch` vs `game_patch`)**: the wiki always reflects the latest patch (`meta.wiki_patch`, e.g. `7.42a`). When reviewing an older replay or quoting exact cooldowns/mana costs/recipes, ALWAYS verify exact patch numbers via `reference_lookup({ kind: "abilities" | "item" })` — never blindly copy raw numbers from wiki prose when patches differ.
2. **Background reference only (never cite as replay evidence)**: in `dota2.ai` replay reviews, wiki lookups are strictly `background_only`. Never cite a wiki lookup as a match `ref`, and never present a wiki example number as a match statistic.
3. **Unknown is not false**: if an embedded table has `upstream_empty: true` (0 rows), treat it as *unpopulated upstream*, never as "no hero has this mechanic".
4. **Language consistency**: wiki text is Chinese. When writing an English review or response, translate mechanics cleanly into natural Dota 2 English (using `en_glossary` when provided) and never leave Chinese characters in English output.
