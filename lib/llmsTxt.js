export const LLMS_TXT = `# dota2.ai
Dota 2 post-match replay coach grounded in Valve replay traces and OpenDota data. Never invent numbers; all displayed numbers come from verified match or replay evidence. Missing data (vision, voice, unparsed timelines) is disclosed.

Midway of Madness (PvE) has a dedicated page at https://dota2.ai/pve with Puppet King N5 hero guides, Q&A and four-player run reviews. Players supply the difficulty. Community pick counts combine difficulties. The replay tools below are for standard matches.

Remote MCP (no install, Streamable HTTP): https://dota2.ai/mcp
One line per client:
- Claude Code: claude mcp add --transport http dota2ai https://dota2.ai/mcp
- Codex: codex mcp add dota2ai --url https://dota2.ai/mcp
- Gemini CLI: gemini mcp add --transport http dota2ai https://dota2.ai/mcp
- Any other MCP client: https://dota2.ai/mcp (POST with Accept: application/json, text/event-stream)

Tools on /mcp:
- replay_review({match_id, hero?, lang?, retry?, refresh?}) — full replay-backed review; never blocks: while status is parsing or reviewing, call again after poll_after_sec (typically 2-4 minutes total).
- replay_ask({match_id, hero, question, lang?}) — follow-up question answered from the match's parsed replay trace (facts checked against the replay).
- match_scoreboard({match_id, hero?}) — factual 10-player scoreboard (roster, K/D/A, items, net worth, gold graph, data gaps; optional hero slice).
- recent_matches({account}) — a player's recent public matches (friend code or profile link).
- hero_matchup({hero, vs, rank?}) — hero vs hero pro & ranked public matchup data (no match needed).
- wiki_lookup({mode?, query?, section?, hero?, heroes?, ability?, item?, items?, include_items?, topics?, table?, type?, scope?, detail?, tables?, limit?, offset?, lang?}) — offline-first progressive Dota 2 Wiki lookup (mechanics, formulas, hero/item edge cases, embedded tables, and cross-hero/item interaction matrices via mode="interact").
- mechanics_lookup({source?, mode?, query?, hero?, heroes?, ability?, item?, items?, topics?, role?, bracket?, section?, table?, type?, scope?, detail?, tables?, include_items?, limit?, offset?, lang?}) — offline-first compiled Dota 2 Mechanics KB (source="kb" default: patch-verified rules, formulas, dispel/BKB/Break interactions, counters, macro benchmarks, neutral/summon units, with explicit wiki conflict propagation) or Dota 2 Wiki (source="wiki").

Pages:
- Review page: /r/{matchId}?hero={hero}&lang=en (also zh, ru, es)
- Player page: /p/{friendCode}

HTTP API:
- GET  /api/agent/{matchId} — replay trace & parse availability + hero roster.
- GET  /api/agent/{matchId}/scoreboard — factual 10-player match scoreboard & gold curve.
- POST /api/agent/{matchId}/prepare — start parsing the Valve replay into a trace.
- GET  /api/agent/{matchId}/review?hero={hero}&lang={en|zh|ru|es} — poll deep review status/result.
- POST /api/agent/{matchId}/review — start a deep replay review ({hero, lang, plan?}).
- POST /api/agent/{matchId}/chat — ask the replay coach a follow-up ({hero, lang, question, history?}).
- GET  /api/agent/{matchId}/evidence?ref={ref}&hero={hero}&lang={en|zh|ru|es} — fetch verified raw replay evidence.
- GET  /api/agent/players/{friendCode}/recent — player recent public games.
- GET  /api/agent/matchup?hero={hero}&vs={hero}[&rank=hg|ca|la|di] — hero matchup brief.
- GET  /api/agent/wiki?mode=search|mechanic|hero|item|table|list|interact[&q=...&section=...&hero=...&heroes=...&items=...&include_items=1&topics=...&table=...&lang=en|zh|ru|es] — Dota 2 Wiki mechanics, formulas, hero/item notes, tables & interaction matrices.
- GET  /api/agent/mechanics?source=kb|wiki&mode=rule|hero|item|interact|counters|macro|units[&q=...&hero=...&heroes=...&item=...&topics=...&role=...&bracket=...&lang=en|zh|ru|es] — compiled patch-verified Dota 2 Mechanics KB & Wiki lookup with explicit conflict propagation.

CLI (repository checkout after npm ci):
  node packages/cli/bin/dota2ai.js help
  node packages/cli/bin/dota2ai.js recent <friend code | profile link>
  node packages/cli/bin/dota2ai.js scoreboard <matchId> [--hero <hero>]
  node packages/cli/bin/dota2ai.js ask <matchId> --hero <hero> "question"
  node packages/cli/bin/dota2ai.js matchup <hero> <vs> [--rank di]
  node packages/cli/bin/dota2ai.js prepare <matchId> --dem <path> [--out <dir>] [--extract <bin>]
  node packages/cli/bin/dota2ai.js wiki <search|mechanic|hero|item|table|interact|list|sync> ...
  node packages/cli/bin/dota2ai.js trace <tool> --trace <file> [--lang en|zh|ru|es] [--json]
Every command supports --lang en|zh|ru|es and --json.

Rate limits apply per caller (IPv6 aggregated by /64). Respect Retry-After.
Dedicated Grok Bot channel: when configured with GROK_CHANNEL_SECRET on the server, authenticated POST /mcp requests carrying X-Dota2ai-Channel-Secret (or Authorization: Bearer <secret>) use the channel's dedicated daily quota (GROK_CHANNEL_REVIEW_DAILY_MAX / GROK_CHANNEL_CHAT_DAILY_MAX) instead of the shared per-egress-IP daily cap, while site-wide hourly/daily/model ceilings still apply, and report usage under the \`grok\` channel on /stats.
`;
