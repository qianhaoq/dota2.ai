import type {
  TeamAuditPhaseId,
  TeamAuditReport,
  TeamAuditSide,
  TeamAuditTone,
} from './api';

type Lang = 'en' | 'zh' | 'ru' | 'es';

const COPY = {
  banner: {
    en: '[Party Recap] Match #{id} · {side}',
    zh: '【开黑复盘局】比赛 #{id} · {side}',
    ru: '[Командный разбор] Матч #{id} · {side}',
    es: '[Resumen de equipo] Partida #{id} · {side}',
  },
  side: {
    radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
    dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
  },
  win: { en: 'Win', zh: '胜利', ru: 'Победа', es: 'Victoria' },
  loss: { en: 'Loss', zh: '失利', ru: 'Поражение', es: 'Derrota' },
  phase: {
    laning: { en: 'Laning', zh: '对线期', ru: 'Лайнинг', es: 'Líneas' },
    midgame: { en: 'Midgame', zh: '中期运营', ru: 'Мидгейм', es: 'Juego medio' },
    late_fights: { en: 'Late Fights', zh: '后期关键团', ru: 'Поздние драки', es: 'Peleas tardías' },
  } as Record<TeamAuditPhaseId, Record<Lang, string>>,
  teamShared: { en: 'Team Rhythm / Draft', zh: '全队配合节奏', ru: 'Командный ритм', es: 'Ritmo de equipo / Draft' },
  notReached: { en: 'Not reached', zh: '未进入该阶段', ru: 'Этап не достигнут', es: 'No alcanzada' },
  redeemed: { en: 'Stage MVP', zh: '本段大腿', ru: 'Лучший на этапе', es: 'Destacado de la fase' },
  arc: { en: 'Plot twist', zh: '反差剧情', ru: 'Поворот матча', es: 'Giro de la partida' },
  link: { en: 'Open replay recap', zh: '看录像回放', ru: 'Открыть разбор с повторами', es: 'Abrir resumen con repeticiones' },
} as const;

export function teamAuditShareUrl(
  matchId: string,
  opts: { side: TeamAuditSide; lang: Lang; tone?: TeamAuditTone; model?: string | null; origin?: string },
): string {
  const base = (opts.origin ?? 'https://dota2.ai').replace(/\/+$/, '');
  const qs = new URLSearchParams({
    mode: 'team',
    side: opts.side,
    lang: opts.lang,
  });
  if (opts.tone && opts.tone !== 'spicy') qs.set('tone', opts.tone);
  // Host-local DSH model ids (`dsh.*`) are not offered on the public website: strip them from external share links.
  if (opts.model && !opts.model.startsWith('dsh.')) qs.set('model', opts.model);
  qs.set('ref', 'share');
  return `${base}/r/${encodeURIComponent(matchId)}?${qs.toString()}`;
}

function heroNameOf(audit: TeamAuditReport, heroKey: string, lang: Lang): string {
  const meta = audit.heroes?.find((h) => h.hero === heroKey);
  if (meta) return meta[lang] ?? meta.en ?? heroKey;
  return audit.display_names?.[heroKey] ?? heroKey;
}

/**
 * Format a verified `TeamAuditReport` into a crisp, group-chat-ready 3-phase party recap card
 * (QQ / WeChat / Discord / NGA). Uses ONLY verified fields on `audit`.
 */
export function formatTeamAuditShareCard(
  audit: TeamAuditReport,
  opts: { matchId: string; lang?: Lang; url?: string | null; model?: string | null; origin?: string },
): string {
  const lang: Lang = opts.lang === 'en' || opts.lang === 'zh' || opts.lang === 'ru' || opts.lang === 'es'
    ? opts.lang
    : audit.lang === 'zh' || audit.lang === 'ru' || audit.lang === 'es'
      ? audit.lang
      : 'en';
  const matchId = String(opts.matchId || audit.match_id || '');
  const sep = lang === 'zh' ? '：' : ': ';
  const sideLabel = COPY.side[audit.side]?.[lang] ?? audit.side;

  const metaBits: string[] = [];
  if (typeof audit.won === 'boolean') metaBits.push(COPY[audit.won ? 'win' : 'loss'][lang]);
  if (audit.duration_clock) metaBits.push(audit.duration_clock);

  const header = COPY.banner[lang].replace('{id}', matchId).replace('{side}', sideLabel);
  const lines: string[] = [
    metaBits.length > 0 ? `${header} (${metaBits.join(' · ')})` : header,
  ];

  const headline = typeof audit.headline === 'string' ? audit.headline.trim() : '';
  if (headline) {
    lines.push(headline);
  }

  const phases = Array.isArray(audit.phases) ? audit.phases : [];
  if (phases.length > 0) {
    lines.push('');
    phases.forEach((p, idx) => {
      const pName = COPY.phase[p.phase]?.[lang] ?? p.phase;
      const winStr = p.window ? ` (${p.window})` : '';
      if (p.status === 'not_reached') {
        lines.push(`${idx + 1}. ${pName}${winStr}${sep}${COPY.notReached[lang]}`);
        return;
      }
      const culpritParts = (Array.isArray(p.culprits) ? p.culprits : []).map((c) => {
        const hName = heroNameOf(audit, c.hero, lang);
        const clocks = (Array.isArray(c.evidence) ? c.evidence : [])
          .map((e) => e.clock)
          .filter((ck): ck is string => Boolean(ck))
          .slice(0, 2);
        const clockTag = clocks.length > 0 ? ` [${clocks.join(', ')}]` : '';
        const tagPart = c.tag ? ` (${c.tag})` : '';
        return `${hName}${tagPart}${clockTag}`;
      });
      const lead = culpritParts.length > 0
        ? culpritParts.join(' / ')
        : p.team_shared
          ? COPY.teamShared[lang]
          : '';
      const summary = typeof p.phase_summary === 'string' ? p.phase_summary.trim() : '';
      const body = lead && summary ? `${lead} — ${summary}` : lead || summary;
      lines.push(`${idx + 1}. ${pName}${winStr}${sep}${body}`);

      const redeemedNames = (Array.isArray(p.redeemed) ? p.redeemed : [])
        .map((r) => heroNameOf(audit, r.hero, lang))
        .filter(Boolean);
      if (redeemedNames.length > 0) {
        lines.push(`   ★ ${COPY.redeemed[lang]}${sep}${redeemedNames.join(', ')}`);
      }
    });
  }

  const arcs = (Array.isArray(audit.reversal_arcs) ? audit.reversal_arcs : []).slice(0, 2);
  if (arcs.length > 0) {
    lines.push('');
    for (const a of arcs) {
      const hName = heroNameOf(audit, a.hero, lang);
      const fromName = COPY.phase[a.from_phase]?.[lang] ?? a.from_phase;
      const toName = COPY.phase[a.to_phase]?.[lang] ?? a.to_phase;
      lines.push(`⚡ ${COPY.arc[lang]}${sep}${hName} (${fromName} → ${toName}) — ${a.arc_label || a.summary}`);
    }
  }

  const shareUrl = opts.url !== undefined
    ? opts.url
    : teamAuditShareUrl(matchId, { side: audit.side, lang, tone: audit.tone, model: opts.model, origin: opts.origin });
  if (shareUrl && shareUrl.trim()) {
    lines.push('');
    lines.push(`${COPY.link[lang]}${sep}${shareUrl.trim()}`);
  }

  return lines.join('\n');
}
