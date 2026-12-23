/**
 * Pure, deterministic helpers over Valve-verified in-run Midway decisions
 * (`lib/data/midway/inrun.json`):
 * - 4 Augment Socket Tools (Upgrader 1500g, Extractor 500g, Duplicator 3125g, Cleanser 625g)
 * - 4 Item-Level Augments & exact rarity scaling traps (Common 0% Amp, non-Legendary 0 Extra Charge)
 * - 7 Quest NPCs & 8 Backstage Visitors with official 4-language names from `names.json`
 * - Deterministic Souvenir Anti-Synergy checker (shared by `pve_inrun_decisions` and `pve_souvenir_compare`)
 */
import { nameOf } from './guide.js';

const NORM = (s) => String(s ?? '').toLowerCase().replace(/[\s_'’.-]+/g, '');

export function createInRun(catalog, augments, names, inrunData) {
  const L = (v, lang) => nameOf(v, lang);

  function npcName(npc, lang) {
    const row = names?.units?.[npc.unit_key];
    return row ? L(row, lang) : npc.key;
  }

  function formatSocketTools(lang) {
    return inrunData.socket_tools.map((t) => ({
      key: t.key,
      name: L(t.name, lang),
      gold_cost: t.gold_cost,
      limited_offer: t.limited_offer,
      free_npc: t.free_npc ? (() => {
        const hit = [...inrunData.quest_npcs, ...inrunData.backstage_npcs].find((n) => n.key === t.free_npc);
        return hit ? npcName(hit, lang) : null;
      })() : null,
      effect: L(t.effect, lang),
      decision_note: L(t.decision_note, lang),
    }));
  }

  function formatItemAugments(lang) {
    return inrunData.item_augments.map((a) => {
      const effect = augments?.effects?.[String(a.id)];
      return {
        id: a.id,
        key: a.key,
        name: effect ? L(effect, lang) : a.key,
        metric: a.metric,
        unit: a.unit,
        tiers: {
          common: a.tiers[0],
          uncommon: a.tiers[1],
          rare: a.tiers[2],
          legendary: a.tiers[3],
        },
        tiers_display: a.tiers.map((v) => (a.unit === '%' ? `${v}%` : `+${v}`)).join(' / '),
        trap: a.trap ? L(a.trap, lang) : null,
        placement: L(a.placement, lang),
      };
    });
  }

  function formatNpcs(list, kind, lang) {
    return list.map((n) => ({
      key: n.key,
      kind,
      name: npcName(n, lang),
      en_name: names?.units?.[n.unit_key]?.en ?? n.key,
      zh_name: names?.units?.[n.unit_key]?.zh ?? null,
      offers: L(n.offers, lang),
      tip: L(n.tip, lang),
    }));
  }

  function formatAntiSynergy(rule, lang) {
    return {
      key: rule.key,
      severity: rule.severity,
      souvenirs: rule.souvenirs.map((sk) => ({
        key: sk,
        name: catalog?.souvenirs?.[sk] ? L(catalog.souvenirs[sk], lang) : sk,
      })),
      npc: rule.npc_key ? (() => {
        const hit = [...inrunData.quest_npcs, ...inrunData.backstage_npcs].find((n) => n.key === rule.npc_key);
        return hit ? npcName(hit, lang) : rule.npc_key;
      })() : null,
      stage: rule.stage ?? null,
      title: L(rule.title, lang),
      reason: L(rule.reason, lang),
      remedy: L(rule.remedy, lang),
    };
  }

  /**
   * Deterministic anti-synergy check for a set of souvenir keys.
   * - Multi-souvenir conflict rules trigger ONLY when ALL listed souvenirs are present in `keys`
   *   (unless `includeSingleWarnings` is true and only 1 of a 2-souvenir fatal pair is present,
   *   in which case `pair_watchouts` warns what NOT to combine it with!).
   * - Single-souvenir NPC/Encore caveat rules trigger whenever that souvenir is in `keys`.
   */
  function checkAntiSynergies(souvenirKeys, lang, { includePairWatchouts = true } = {}) {
    const set = new Set(Array.isArray(souvenirKeys) ? souvenirKeys.filter(Boolean) : []);
    const activeWarnings = [];
    const pairWatchouts = [];
    for (const rule of inrunData.anti_synergies) {
      const matched = rule.souvenirs.filter((sk) => set.has(sk));
      if (matched.length === rule.souvenirs.length) {
        activeWarnings.push(formatAntiSynergy(rule, lang));
      } else if (includePairWatchouts && rule.souvenirs.length > 1 && matched.length > 0) {
        pairWatchouts.push(formatAntiSynergy(rule, lang));
      }
    }
    return { activeWarnings, pairWatchouts };
  }

  function matchQuery(query, lang) {
    const q = String(query ?? '').trim();
    if (!q) return null;
    const ql = q.toLowerCase();
    const qn = NORM(q);
    const hits = (fields) => fields.some((f) => {
      if (!f) return false;
      const s = String(f);
      return s.toLowerCase().includes(ql) || NORM(s).includes(qn);
    });
    const tools = formatSocketTools(lang).filter((t, i) => {
      const raw = inrunData.socket_tools[i];
      return hits([t.key, raw.item_key, ...Object.values(raw.name), t.effect]);
    });
    const itemAugs = formatItemAugments(lang).filter((a, i) => {
      const raw = inrunData.item_augments[i];
      const eff = augments?.effects?.[String(raw.id)] ?? {};
      return hits([a.key, String(a.id), ...Object.values(eff), a.trap]);
    });
    const questNpcs = formatNpcs(inrunData.quest_npcs, 'quest', lang).filter((n, i) => {
      const raw = inrunData.quest_npcs[i];
      const u = names?.units?.[raw.unit_key] ?? {};
      return hits([n.key, ...Object.values(u), n.offers]);
    });
    const backstageNpcs = formatNpcs(inrunData.backstage_npcs, 'backstage', lang).filter((n, i) => {
      const raw = inrunData.backstage_npcs[i];
      const u = names?.units?.[raw.unit_key] ?? {};
      return hits([n.key, ...Object.values(u), n.offers]);
    });
    const anti = inrunData.anti_synergies
      .filter((r) => hits([
        r.key,
        ...r.souvenirs,
        ...r.souvenirs.flatMap((sk) => Object.values(catalog?.souvenirs?.[sk] ?? {})),
        ...Object.values(r.title),
      ]))
      .map((r) => formatAntiSynergy(r, lang));
    return { tools, itemAugs, questNpcs, backstageNpcs, anti };
  }

  return {
    socketTools: formatSocketTools,
    itemAugments: formatItemAugments,
    questNpcs: (lang) => formatNpcs(inrunData.quest_npcs, 'quest', lang),
    backstageNpcs: (lang) => formatNpcs(inrunData.backstage_npcs, 'backstage', lang),
    allAntiSynergies: (lang) => inrunData.anti_synergies.map((r) => formatAntiSynergy(r, lang)),
    checkAntiSynergies,
    matchQuery,
    fallbackGold: inrunData.event_npc_fallback_gold,
  };
}
