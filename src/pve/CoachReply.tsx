import React from 'react';
import type { AdvisorEvidence } from '../agent/api';
import { useLang, type Lang } from '../coach/ui';
import type { Hero } from './api';
import { Inventory } from './BattleView';
import { battlesFor, combat, counters, encounters, equipmentRecord, toolKeys } from './combat';
import { clearsFor, nameOf } from './guide';
import { GuideIcon, Icon, words } from './ui';

// The server joins selected actions with blank lines. A guide action starts
// with its label on a separate line. Leave plain advice fully visible.
export function CoachReply({ answer }: { answer: string }) {
  const { L } = useLang();
  const toolFor = (line: string) => toolKeys.find(key => line.startsWith(L(counters[key].name) + ' · '));
  return <div className="mw-answer">
    {answer.split('\n\n').map((part, i) => {
      const [title, ...lines] = part.split('\n');
      if (!lines.length) return <p key={i}>{part}</p>;
      const tool = toolFor(title);
      const heading = <strong>{tool && <GuideIcon id={'i-' + tool} />}{title}</strong>;
      const body = <div className="mw-tip-body">
        {lines.map((line, j) => {
          const item = toolFor(line);
          return <p key={j} className={item ? 'mw-tip-item' : undefined}>
            {item && <GuideIcon id={'i-' + item} />}{line}
          </p>;
        })}
      </div>;
      // Keep short sequences such as a skill or item order in view.
      if (i === 0 || lines.length === 1 || lines[0].includes(' → ')) {
        return <div key={i} className="mw-tip">{heading}{body}</div>;
      }
      return <details className="mw-tip" key={i}>
        <summary>{heading}<Icon name="down" size={16} /></summary>
        {body}
      </details>;
    })}
  </div>;
}

const transcript = words('Full equipment record', '完整装备记录', 'Вся экипировка текстом', 'Registro de equipo completo');

// A self-report, a guide example or a client/server version mismatch can
// never supply a reviewed inventory. In those cases keep the original text.
function citedFight(row: AdvisorEvidence, verifiedId: string | null, hero: Hero, lang: Lang) {
  if (!verifiedId || row.kind !== 'match') return;
  const list = battlesFor(verifiedId, hero.key);
  const run = list && clearsFor(hero.key, lang).find(r => r.id === verifiedId);
  if (!run) return;
  return list?.find(fight => {
    const boss = fight.boss === 'cogliacci' ? combat.cogliacci : encounters[fight.boss].name;
    const ref = equipmentRecord(run, nameOf(hero, lang), nameOf(boss, lang), fight, lang);
    return row.label === ref.label && row.detail === ref.detail;
  });
}

export function CoachSource({ row, label, hero, verifiedId }: {
  row: AdvisorEvidence; label: string; hero: Hero; verifiedId: string | null;
}) {
  const { lang, L } = useLang();
  const fight = citedFight(row, verifiedId, hero, lang);
  const title = <strong>{label} · {row.label}</strong>;
  if (fight) return <div className="mw-ref mw-cited-kit">
    {title}
    <Inventory items={fight.items} />
    <details>
      <summary>{L(transcript)}<Icon name="down" size={14} /></summary>
      <p>{row.detail}</p>
    </details>
  </div>;
  if (row.detail.includes('\n')) return <details className="mw-ref mw-long-source">
    <summary>{title}<Icon name="down" size={14} /></summary>
    <p>{row.detail}</p>
  </details>;
  return <div className="mw-ref">{title}<p>{row.detail}</p></div>;
}
