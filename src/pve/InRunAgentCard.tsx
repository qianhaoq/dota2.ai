import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import type { Hero } from './api';
import { inrun, references } from './guide';
import { Icon, SourceLink, words } from './ui';

type InRunTab = 'tools' | 'npcs' | 'antisynergy';

interface SocketToolRow {
  key: string;
  name: string;
  gold_cost: number;
  free_npc: string | null;
  effect: string;
  decision_note: string;
}
interface ItemAugmentRow {
  key: string;
  name: string;
  tiers_display: string;
  trap: string | null;
  placement: string;
}
interface NpcRow {
  key: string;
  name: string;
  offers: string;
  tip: string;
}
interface AntiSynergyRow {
  key: string;
  severity: string;
  title: string;
  reason: string;
  remedy: string;
}

const C = {
  heading: words(
    'In-Run Agent Decisions · Socket Tools, 15 NPCs & Anti-Synergies',
    '局内 AI 决策卡 · 强化工具、15 位 NPC 与致命负协同',
    'Решения в забеге · Инструменты, 15 NPC и анти-синергии',
    'Decisiones en partida · Herramientas, 15 NPC y antisinergias',
  ),
  tabTools: words('Socket tools & traps', '强化工具与数值陷阱', 'Инструменты и ловушки', 'Herramientas y trampas'),
  tabNpcs: words('15 Event NPCs', '15 位局内 NPC', '15 NPC события', '15 NPC del evento'),
  tabAnti: words('Anti-synergy traps', '致命负协同避坑', 'Анти-синергии', 'Trampas de antisinergia'),
  toolsSub: words('4 Augment Socket Tools (exact Valve prices)', '4 种强化工具（Valve 实测定价）', '4 инструмента гнёзд (точные цены)', '4 herramientas de engarce (precios exactos)'),
  augsSub: words('4 Item-Level Augments & Rarity Traps', '4 种装备级强化与稀有度陷阱', '4 усиления предметов и ловушки редкости', '4 mejoras de objeto y trampas de rareza'),
  questNpcs: words('7 Quest NPCs (1 per Act)', '7 位任务 NPC（每幕随机遇到）', '7 квестовых NPC (1 за акт)', '7 NPC de misión (1 por acto)'),
  backstageNpcs: words('8 Backstage Visitors', '8 位后台访客 NPC', '8 NPC за сценой', '8 visitantes tras bastidores'),
  askTools: words('Ask AI Co-Pilot how to spend socket tools', '问 AI 副驾驶强化工具与插孔怎么分配', 'Спросить ИИ про инструменты гнёзд', 'Preguntar al copiloto por herramientas'),
  askNpcs: words('Ask AI Co-Pilot which NPC offers fit this hero', '问 AI 副驾驶这些 NPC 选项该怎么选', 'Спросить ИИ про выбор NPC', 'Preguntar al copiloto por estos NPC'),
  askAnti: words('Ask AI Co-Pilot to audit souvenir traps for this hero', '让 AI 副驾驶检查当前英雄的纪念品避坑点', 'Проверить ловушки сувениров с ИИ', 'Auditar trampas de recuerdos con IA'),
  sevFatal: words('FATAL', '致命', 'ФАТАЛЬНО', 'LETAL'),
  sevSevere: words('SEVERE', '高危', 'ОПАСНО', 'GRAVE'),
  sevCaution: words('CAUTION', '注意', 'ОСТОРОЖНО', 'AVISO'),
  freeFrom: words('Free via', '免费来源', 'Бесплатно у', 'Gratis en'),
  trapTag: words('Trap', '陷阱', 'Ловушка', 'Trampa'),
  codexNote: words(
    'Need the full static item/souvenir/stage encyclopedia or community build plaza? Pair this AI Co-Pilot with',
    '需要查全量静态英雄/道具/关卡数据或玩家构筑广场？搭配使用',
    'Нужна полная статичная энциклопедия и площадь сборок? Используй в паре с',
    '¿Buscas la enciclopedia estática completa y plaza de builds? Combina este copiloto con',
  ),
  codexLink: words('Miluan Tujian (miluantujian.com)', '迷乱奇境图鉴 (miluantujian.com)', 'Miluan Tujian (miluantujian.com)', 'Miluan Tujian (miluantujian.com)'),
};

function buildInRunPrompt(tab: InRunTab, lang: 'en' | 'zh' | 'ru' | 'es', heroName: string): string {
  if (tab === 'tools') {
    if (lang === 'zh') return `结合 ${heroName} 的 N5 配装节奏，帮我规划 4 种强化工具（升级器 1,500 金、提取器 500 金、复制器 3,125 金、净化器 625 金）和 4 种装备级强化（尤其强化增幅白装 0%、额外充能仅传说 +1 的陷阱）的优先级。`;
    if (lang === 'ru') return `Для ${heroName} на N5 распиши приоритет 4 инструментов гнёзд (Улучшитель 1500, Извлекатель 500, Дубликатор 3125, Очиститель 625) и 4 усилений предметов (включая ловушки 0% и +1 заряда только на легендарном).`;
    if (lang === 'es') return `Para ${heroName} en N5, prioriza las 4 herramientas de engarce (1500/500/3125/625 oro) y las 4 mejoras de objeto (incluidas las trampas del 0 % y +1 carga solo en Legendaria).`;
    return `For ${heroName} on N5, prioritize the 4 augment socket tools (Upgrader 1,500g, Extractor 500g, Duplicator 3,125g, Cleanser 625g) and the 4 item-level augments (including the 0% Common Augment Amplification and Legendary-only Extra Item Charge traps).`;
  }
  if (tab === 'npcs') {
    if (lang === 'zh') return `我用 ${heroName} 单排冲 N5，遇到任务 NPC（波戈、肥仔、福尔图娜、憨包、斯小达、斯小拉、闪闪）和后台访客（炸毛怪、蛋叔、阿斯摩蒂尔、老滑头、老铁、破烂王、复印哥、超绝蛙）时，哪些选项必拿、哪些要直接跳过？`;
    if (lang === 'ru') return `Я играю на ${heroName} на N5: какие предложения квестовых NPC и посетителей за сценой (Пого, Крепыш, Асмодель, Яйкин, Переработус, Копирка, Дузя) стоит брать, а какие пропускать?`;
    if (lang === 'es') return `Jugando ${heroName} en N5, ¿qué ofertas de los NPC de misión y tras bastidores (Pogo, Tubby, Asmodeal, Eggmund, Recicleseo, Ditto, Doozy) debo aceptar y cuáles evitar?`;
    return `Playing ${heroName} on N5, which Quest NPC and Backstage Visitor offers (Pogo, Tubby, Asmodeal, Eggmund, Recycleseus, Ditto, Doozy) should I take and which should I skip?`;
  }
  if (lang === 'zh') return `帮我检查 ${heroName} 打 N5 时需要避开的纪念品负协同和局内陷阱（如蛇发女妖宝石+虚无之矛、蛇发女妖宝石+凤凰余烬、易碎蛋、诅咒交易、安可期加特林核心断层等），以及不小心拿到后怎么补救。`;
  if (lang === 'ru') return `Проверь анти-синергии сувениров и ловушки для ${heroName} на N5 (Gorgon's Gem + Nothl Spear, Phoenix Ash, Хрупкое яйцо, Проклятая сделка, Gatling Core на «На бис») и как исправить ошибку.`;
  if (lang === 'es') return `Revisa las antisinergias de recuerdos y trampas para ${heroName} en N5 (Gema de la Gorgona + Lanza de Nothl, Ceniza de Fénix, Huevo frágil, Pacto maldito, Núcleo Multicañón en Bis) y cómo remediarlas.`;
  return `Audit souvenir anti-synergies and in-run traps for ${heroName} on N5 (Gorgon's Gem + Nothl Spear, Gorgon's Gem + Phoenix Ash, Fragile Egg, Hexed Bargain, Gatling Core on Encore) and how to recover if picked.`;
}

export function InRunAgentCard({ hero, onAskPrompt }: { hero: Hero; onAskPrompt?: (prompt: string) => void }) {
  const { lang, L } = useLang();
  const [tab, setTab] = useState<InRunTab>('tools');
  const [npcKind, setNpcKind] = useState<'quest' | 'backstage'>('backstage');
  const tools = inrun.socketTools(lang) as SocketToolRow[];
  const itemAugs = inrun.itemAugments(lang) as ItemAugmentRow[];
  const questNpcs = inrun.questNpcs(lang) as NpcRow[];
  const backstageNpcs = inrun.backstageNpcs(lang) as NpcRow[];
  const anti = inrun.allAntiSynergies(lang) as AntiSynergyRow[];
  const sources = references(hero.key, lang);

  const sevLabel = (s: string) => (s === 'fatal' ? L(C.sevFatal) : s === 'severe' ? L(C.sevSevere) : L(C.sevCaution));
  const askLabel = tab === 'tools' ? L(C.askTools) : tab === 'npcs' ? L(C.askNpcs) : L(C.askAnti);

  return (
    <section className="mw-inrun-card" aria-label={L(C.heading)}>
      <div className="mw-row">
        <h3><Icon name="guide" size={16} />{L(C.heading)}</h3>
      </div>
      <div className="mw-stage-switch" role="group" aria-label={L(C.heading)}>
        {([
          ['tools', C.tabTools],
          ['npcs', C.tabNpcs],
          ['antisynergy', C.tabAnti],
        ] as const).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
            {L(label)}
          </button>
        ))}
      </div>

      {tab === 'tools' && (
        <div className="mw-inrun-panel" aria-live="polite">
          <h4>{L(C.toolsSub)}</h4>
          <div className="mw-inrun-grid">
            {tools.map((t) => (
              <article key={t.key} className="mw-inrun-item">
                <div className="mw-inrun-item-head">
                  <strong>{t.name}</strong>
                  <span className="mw-inrun-price">{t.gold_cost.toLocaleString(lang)}g</span>
                </div>
                <p>{t.effect}</p>
                <p className="mw-inrun-tip">{t.decision_note}</p>
                {t.free_npc && <span className="mw-inrun-meta">{L(C.freeFrom)}: {t.free_npc}</span>}
              </article>
            ))}
          </div>
          <h4>{L(C.augsSub)}</h4>
          <div className="mw-inrun-grid">
            {itemAugs.map((a) => (
              <article key={a.key} className="mw-inrun-item">
                <div className="mw-inrun-item-head">
                  <strong>{a.name}</strong>
                  <span className="mw-inrun-tiers">{a.tiers_display}</span>
                </div>
                {a.trap && <p className="mw-trap-pill"><strong>{L(C.trapTag)}:</strong> {a.trap}</p>}
                <p className="mw-inrun-tip">{a.placement}</p>
              </article>
            ))}
          </div>
        </div>
      )}

      {tab === 'npcs' && (
        <div className="mw-inrun-panel" aria-live="polite">
          <div className="mw-seg" role="group" aria-label={L(C.tabNpcs)}>
            <button type="button" aria-pressed={npcKind === 'backstage'} onClick={() => setNpcKind('backstage')}>
              {L(C.backstageNpcs)}
            </button>
            <button type="button" aria-pressed={npcKind === 'quest'} onClick={() => setNpcKind('quest')}>
              {L(C.questNpcs)}
            </button>
          </div>
          <div className="mw-inrun-grid">
            {(npcKind === 'quest' ? questNpcs : backstageNpcs).map((n) => (
              <article key={n.key} className="mw-inrun-item">
                <div className="mw-inrun-item-head">
                  <strong>{n.name}</strong>
                </div>
                <p className="mw-inrun-offers">{n.offers}</p>
                <p className="mw-inrun-tip">{n.tip}</p>
              </article>
            ))}
          </div>
        </div>
      )}

      {tab === 'antisynergy' && (
        <div className="mw-inrun-panel" aria-live="polite">
          <div className="mw-inrun-anti-list">
            {anti.map((w) => (
              <article key={w.key} className="mw-inrun-anti" data-severity={w.severity}>
                <div className="mw-inrun-item-head">
                  <strong>{w.title}</strong>
                  <span className="mw-sev-badge" data-severity={w.severity}>{sevLabel(w.severity)}</span>
                </div>
                <p>{w.reason}</p>
                <p className="mw-inrun-tip">{w.remedy}</p>
              </article>
            ))}
          </div>
        </div>
      )}

      <div className="mw-inrun-foot">
        {onAskPrompt && (
          <button
            type="button"
            className="mw-primary mw-inrun-ask"
            onClick={() => onAskPrompt(buildInRunPrompt(tab, lang, L(hero)))}
          >
            <Icon name="ask" size={15} />{askLabel}
          </button>
        )}
        <p className="mw-codex-strip">
          <span>{L(C.codexNote)}</span>{' '}
          <SourceLink href={sources.codex}>{L(C.codexLink)}</SourceLink>
        </p>
      </div>
    </section>
  );
}
