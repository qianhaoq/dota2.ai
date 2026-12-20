import React from 'react';
import { useLang } from '../coach/ui';
import type { Hero } from './api';
import { playbook } from './guide';
import { GuideIcon, Icon, words } from './ui';

type PoolItem = {
  key: string;
  name: string;
  source: 'store' | 'antique' | 'shop_part';
  parts?: string[];
  sell_after_act3?: boolean;
};

const C = {
  heading: words('N5 meta strategy & full-run build', 'N5 实战定位与全程配装', 'Мета-план и полная сборка на N5', 'Plan meta N5 y ciclo de objetos'),
  playbookLink: words('Universal N5 formulas', '查看 N5 通用公式', 'Общие формулы N5', 'Fórmulas generales N5'),
  winLabel: words('How this hero wins N5', '通关思路', 'Как побеждать на N5', 'Cómo gana en N5'),
  pitfallLabel: words('Common N5 trap', '常见翻车点', 'Частая ошибка', 'Trampa habitual'),
  noLifesteal: words(
    'Zero lifesteal items in shop/antique pool — rely on teammate Ristul’s Devotion or slot Wind Waker / Wand of the Brine.',
    '物品池无任何吸血装 — 依赖队友大祭品，或固定留格做风之杖 / 苍洋魔杖保命。',
    'В пуле нет предметов на вампиризм — опирайся на Ristul’s Devotion союзника или бери Wind Waker / Wand of the Brine.',
    'Cero objetos de robo de vida en tienda/reliquias: depende de Ristul’s Devotion aliado o lleva Wind Waker / Wand of the Brine.',
  ),
  noSatanic: words(
    'No Satanic in pool — use Paladin Sword, Slippers of the Abyss, or Vindicator’s Axe for lifesteal.',
    '物品池无撒旦 — 吸血改用骑士剑、深渊便鞋或正义之斧。',
    'В пуле нет Satanic — для вампиризма бери Paladin Sword, Slippers of the Abyss или Vindicator’s Axe.',
    'Sin Satanic en tienda: usa Paladin Sword, Slippers of the Abyss o Vindicator’s Axe para robo de vida.',
  ),
  lifecycleToggle: words('Full 6-slot pool-verified lifecycle & socket anchors', '展开本英雄物品池全程配装与镶嵌锚点', 'Полный цикл сборки из пула героя и гнёзда', 'Ciclo completo verificado en tienda y anclas de mejora'),
  bridge: words('Act I–III wave-clear bridge', '一至三幕清怪过渡', 'Зачистка (акты I–III)', 'Puente de limpieza (Actos I–III)'),
  boots: words('Endgame boots in pool', '池内毕业鞋', 'Сапоги из пула', 'Botas finales en piscina'),
  core: words('Core endgame / aura options', '核心毕业与光环件', 'Ключевые слоты / ауры', 'Núcleo final y auras'),
  auras: words('Team survival auras in pool', '池内团队光环装', 'Командные ауры в пуле', 'Auras de equipo en piscina'),
  luxury: words('Late-game gold sinks in pool', '大后期溢金升级', 'Поздние слоты', 'Mejoras de oro tardío'),
  anchors: words('Permanent socket anchors', '常驻高阶强化锚点', 'Слоты под лучшие гнёзда', 'Anclas para mejoras altas'),
  sellAct3: words('sell after Act III', '三幕后可卖', 'продать после III акта', 'vender tras Acto III'),
  shopPart: words('shop part', '商店散件', 'деталь лавки', 'pieza de tienda'),
  socketHint: words(
    'Put Item Stats, Augment Amplification, and Extra Item Charge on permanent anchor items above — never on temporary wave-clear bridges.',
    '「装备属性」「强化增幅」「额外充能」集中镶在上述常驻大件上，绝不要浪费在三幕后要卖的过渡装里。',
    'Ставь усиления статов, усиление улучшений и доп. заряд в постоянные слоты выше — не во временные предметы на фарм.',
    'Pon Atributos, Potencia de mejoras y Carga extra en las piezas permanentes de arriba, nunca en puentes temporales.',
  ),
  sampleNote: words(
    'Verified N5 clears sample (Cogliacci direct dmg, may omit summons)',
    '已核实 N5 通关样本（尾王直伤，可能不含召唤物）',
    'Проверенные победы N5 (прямой урон по Кольяччи, без призывов)',
    'Muestra de victorias N5 (daño directo a Cogliacci, puede omitir invocaciones)',
  ),
};

function ItemRow({ label, items }: { label: string; items: PoolItem[] }) {
  const { L } = useLang();
  if (!items.length) return null;
  return (
    <div className="mw-lc-row">
      <dt>{label}</dt>
      <dd>
        {items.map((it) => (
          <span key={it.key} className="mw-lc-pill" title={it.parts ? `${it.name} = ${it.parts.join(' + ')}` : it.name}>
            <GuideIcon id={'i-' + it.key} />
            <span>
              <strong>{it.name}</strong>
              {it.parts && <small className="mw-lc-parts"> ({it.parts.join(' + ')})</small>}
              {it.sell_after_act3 && <em className="mw-lc-flag">{L(C.sellAct3)}</em>}
              {it.source === 'shop_part' && <em className="mw-lc-flag">{L(C.shopPart)}</em>}
            </span>
          </span>
        ))}
      </dd>
    </div>
  );
}

export function HeroMetaPlan({ hero, onViewPlaybook }: { hero: Hero; onViewPlaybook: () => void }) {
  const { lang, L } = useLang();
  const meta = playbook.heroMeta(hero.key, lang);
  if (!meta) return null;
  const sample = meta.verified_cogliacci_sample;
  const n = (v: number) => v.toLocaleString(lang);
  return (
    <section className="mw-meta-plan" aria-label={L(C.heading)}>
      <div className="mw-row">
        <h3><Icon name="crown" size={16} />{L(C.heading)}</h3>
        <button type="button" className="mw-text" onClick={onViewPlaybook}>
          {L(C.playbookLink)} <Icon name="next" size={14} />
        </button>
      </div>
      <p className="mw-meta-badges">
        <span className="mw-arch-badge" data-arch={meta.archetype}>{meta.archetype_label}</span>
        <span aria-hidden="true"> · </span>
        <span className="mw-solo-badge" data-solo={meta.solo}>{meta.solo_label}</span>
        {sample && (
          <>
            <span aria-hidden="true"> · </span>
            <span className="mw-sample-badge" title={L(C.sampleNote)}>
              {n(sample.max_damage)}
              {sample.max_damage_share_pct != null
                ? ` (${sample.max_damage_share_pct}%)`
                : sample.max_share_pct != null
                  ? ` · max ${sample.max_share_pct}% (4/4 n=${sample.share_sample_n})`
                  : ''}
              {' · n='}{sample.n}
            </span>
          </>
        )}
      </p>
      {!meta.has_any_lifesteal_in_pool && (
        <p className="mw-alert-pill" role="note">{L(C.noLifesteal)}</p>
      )}
      {meta.has_attack_lifesteal_in_pool && meta.has_daedalus_in_pool && !meta.has_satanic_in_pool && (
        <p className="mw-alert-pill" role="note">{L(C.noSatanic)}</p>
      )}
      <div className="mw-meta-copy">
        <p><span className="mw-tag">{L(C.winLabel)}</span> {meta.win_plan}</p>
        <p className="mw-meta-pitfall"><span className="mw-tag">{L(C.pitfallLabel)}</span> {meta.pitfall}</p>
      </div>
      <details className="mw-lifecycle">
        <summary><span>{L(C.lifecycleToggle)}</span><Icon name="down" size={16} /></summary>
        <dl className="mw-lc-list">
          <ItemRow label={L(C.bridge)} items={meta.lifecycle.bridge as PoolItem[]} />
          <ItemRow label={L(C.boots)} items={meta.lifecycle.boots as PoolItem[]} />
          <ItemRow label={L(C.core)} items={meta.lifecycle.core as PoolItem[]} />
          <ItemRow label={L(C.auras)} items={meta.lifecycle.auras as PoolItem[]} />
          <ItemRow label={L(C.luxury)} items={meta.lifecycle.luxury as PoolItem[]} />
          <ItemRow label={L(C.anchors)} items={meta.lifecycle.socket_anchors as PoolItem[]} />
        </dl>
        <p className="mw-note">{L(C.socketHint)}</p>
        {sample && <p className="mw-note">{L(C.sampleNote)}: {n(sample.min_damage)}–{n(sample.max_damage)} / {n(sample.cogliacci_verified_hp)} (n={sample.n}).</p>}
      </details>
    </section>
  );
}
