import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import type { Hero } from './api';
import { ARCHETYPES, heroFor, playbook, type Archetype } from './guide';
import { Icon, words } from './ui';

type FormulaTab = 'physical_carry' | 'team_enabler' | 'sockets_and_exchange';

const C = {
  heading: words('N5 Universal Playbook & Build Formulas', 'N5 通关总纲与通用配装公式', 'Общее руководство и формулы сборок N5', 'Manual general y fórmulas de N5'),
  tabPhys: words('Physical carry formula', '物理平A大核公式', 'Формула физ-керри', 'Fórmula carry físico'),
  tabEnabler: words('Team aura & save formula', '团队光环保核公式', 'Формула аур и сейвов', 'Fórmula auras y soporte'),
  tabSockets: words('Sockets & pre-run points', '强化镶嵌与局外加点', 'Гнёзда и очки', 'Mejoras y puntos'),
  rosterToggle: words('All 31 heroes by N5 carry archetype (click to open guide)', '按 N5 定位查看全部 31 位英雄（点击直达攻略）', 'Все 31 герой по ролям N5 (нажми для гайда)', 'Los 31 héroes por arquetipo N5 (pulsa para abrir guía)'),
  disclaimer: words(
    'Archetype tags summarize practical N5 squad roles (editorial guidance, not guaranteed win rates). Boss HP 248,997 is measured across 6 full verified N5 clears.',
    '定位分类总结自高难实战与英雄物品池（参考思路，非胜率保证）。木偶王 248,997 血量实测自 6 场完整已核实 N5 通关录像。',
    'Роли отражают практическую мету и пулы предметов (ориентир, не гарантия побед). 248 997 HP Кольяччи измерены по 6 проверенным победам N5.',
    'Los arquetipos resumen la meta práctica y tiendas (guía editorial, no tasa garantizada). Los 248.997 PV se midieron en 6 victorias N5 verificadas.',
  ),
};

export function N5PlaybookCard({ hero, onSelectHero }: { hero: Hero; onSelectHero?: (h: Hero) => void }) {
  const { lang, L } = useLang();
  const [tab, setTab] = useState<FormulaTab>('physical_carry');
  const universal = playbook.universalSummary(lang);
  const activeBlock = universal[tab];
  const groups = ARCHETYPES.map((arch) => ({
    key: arch as Archetype,
    info: universal.archetypes[arch],
    heroes: playbook.heroesByArchetype(arch, lang),
  }));
  return (
    <section className="mw-meta-playbook" aria-label={L(C.heading)}>
      <h3><Icon name="crown" size={16} />{L(C.heading)}</h3>
      <div className="mw-win-cond">
        <strong>{universal.win_condition.title}</strong>
        <p>{universal.win_condition.body}</p>
      </div>
      <div className="mw-stage-switch" role="group" aria-label={L(C.heading)}>
        {([
          ['physical_carry', C.tabPhys],
          ['team_enabler', C.tabEnabler],
          ['sockets_and_exchange', C.tabSockets],
        ] as const).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
            {L(label)}
          </button>
        ))}
      </div>
      <div className="mw-formula-panel" aria-live="polite">
        <h4>{activeBlock.title}</h4>
        <ol className="mw-formula-steps">
          {activeBlock.steps.map((step: string, idx: number) => <li key={idx}>{step}</li>)}
        </ol>
      </div>
      <details className="mw-arch-directory">
        <summary><span>{L(C.rosterToggle)}</span><Icon name="down" size={16} /></summary>
        <div className="mw-arch-groups">
          {groups.map((g) => (
            <div key={g.key} className="mw-arch-group">
              <div className="mw-arch-group-head">
                <span className="mw-arch-badge" data-arch={g.key}>{g.info.label} · {g.heroes.length}</span>
                <span className="mw-note">{g.info.summary}</span>
              </div>
              <div className="mw-arch-chips">
                {g.heroes.map((row) => {
                  const target = heroFor(row.key);
                  return (
                    <button
                      key={row.key}
                      type="button"
                      className="mw-arch-hero-chip"
                      aria-pressed={row.key === hero.key}
                      onClick={() => target && onSelectHero?.(target)}
                    >
                      <span>{row.hero}</span>
                      {row.verified_cogliacci_max_share_pct != null && (
                        <small>{row.verified_cogliacci_max_share_pct}%</small>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <p className="mw-note">{L(C.disclaimer)}</p>
      </details>
    </section>
  );
}
