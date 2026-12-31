import React, { useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useByokKey } from '../agent/byokStore';
import { ArrowUpRight, CirclePlay, CodeXml, Sliders, Users, X } from './Icons';
import { ByokKeyPanel } from './OwnModel';
import { useLang } from './ui';
import { samples } from '../inkLesson/scores.json';

const copy = {
  lesson: { zh: '兽王 · 实战精讲', en: 'Beastmaster · In Chinese', ru: 'Бистмастер · На китайском', es: 'Beastmaster · En chino' },
  loss: { zh: '领先三千，怎么输的？', en: 'How did a 3k lead slip away?', ru: 'Куда делись 3 тысячи отрыва?', es: '¿Cómo se perdió una ventaja de 3 mil?' },
  play: { zh: '看关键六分钟', en: 'Watch the turning point', ru: 'Смотреть перелом', es: 'Ver el punto de inflexión' },
  gold: { zh: '收入差', en: 'Income', ru: 'Доход', es: 'Ingreso' },
  connect: { zh: '更多使用方式', en: 'More ways to review', ru: 'Другие способы разбора', es: 'Más formas de analizar' },
  mcp: { zh: 'MCP 接入', en: 'Connect via MCP', ru: 'Подключить MCP', es: 'Conectar por MCP' },
  mcpHint: { zh: '让 AI 助手查对局、读录像', en: 'Give your AI assistant replay tools', ru: 'Инструменты повторов для ИИ', es: 'Herramientas de partidas para tu IA' },
  business: { zh: '企业接入 · Business', en: 'Business', ru: 'Для бизнеса', es: 'Para empresas' },
  businessHint: { zh: '战队、平台对接 HTTP API', en: 'HTTP API for teams and apps', ru: 'HTTP API для команд и сервисов', es: 'API HTTP para equipos y apps' },
  key: { zh: '自带 API Key', en: 'Use your API key', ru: 'Свой API-ключ', es: 'Usa tu clave de API' },
  model: { zh: '用自己的模型额度复盘', en: 'Review on your model quota', ru: 'Разбор за счёт своей квоты', es: 'Analiza con tu propia cuota' },
  close: { zh: '关闭', en: 'Close', ru: 'Закрыть', es: 'Cerrar' },
};

// Only the annotated lesson links here. The trace for a visitor’s own match is separate.
const swing = samples.filter((s): s is typeof s & { gold: number } =>
  s.sec >= 1500 && s.sec <= 1860 && s.gold != null);
const height = (gold: number) => 40 - gold / 100;
const path = swing.map(({ sec, gold }, i) =>
  `${i ? 'L' : 'M'}${4 + (sec - 1500) / 2} ${height(gold)}`).join(' ');

export function FeaturedMatch() {
  const { L } = useLang();
  return (
    <div className="hp-ink">
      <a href="/ink-replay.html">
        <span className="hp-sun" aria-hidden="true" />
        <img src="/ink/beastmaster.webp" alt="" width="500" height="500" />
        <span className="hp-feature-copy">
          <span className="hp-edition">{L(copy.lesson)}</span>
          <strong>{L(copy.loss)}</strong>
          {swing.length === 7 && <span className="hp-mini">
            <span><time>25′</time> +{swing[0].gold.toLocaleString('en-US')}</span>
            <svg aria-hidden="true" viewBox="0 0 188 76">
              <path d="M0 40H188" stroke="currentColor" opacity=".4" strokeDasharray="3 4"/>
              <path className="hp-stroke" d={path} fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" pathLength="1"/>
              <circle cx="4" cy={height(swing[0].gold)} r="4" fill="#126451"/>
              <circle cx="184" cy={height(swing[6].gold)} r="4" fill="#ac321e"/>
            </svg>
            <span>{L(copy.gold)}</span>
            <span><time>31′</time> {swing[6].gold.toLocaleString('en-US').replace('-', '−')}</span>
          </span>}
          <span className="hp-play"><CirclePlay size={21}/>{L(copy.play)}</span>
        </span>
      </a>
    </div>
  );
}

export function HomeAccess() {
  const { lang, L } = useLang();
  const { hash, search, pathname } = useLocation();
  const navigate = useNavigate();
  const ref = useRef<HTMLDialogElement>(null);
  const { key, providerSpec } = useByokKey();
  const open = hash === '#byok';
  const close = () => navigate({ pathname, search }, { replace: true, preventScrollReset: true });
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, [open]);

  return (
    <nav className="hp-connect" aria-label={L(copy.connect)}>
      <Link to={`/developers?lang=${lang}#ways-mcp`}>
        <CodeXml size={24}/><span><strong>{L(copy.mcp)}</strong>{L(copy.mcpHint)}</span><ArrowUpRight size={16}/>
      </Link>
      <Link to={`/developers?lang=${lang}#business`}>
        <Users size={24}/><span><strong>{L(copy.business)}</strong>{L(copy.businessHint)}</span><ArrowUpRight size={16}/>
      </Link>
      <button type="button" aria-expanded={open} aria-haspopup="dialog"
        onClick={() => navigate({ pathname, search, hash: '#byok' }, { replace: true, preventScrollReset: true })}>
        <Sliders size={24}/><span><strong>{L(copy.key)}</strong>{key ? L(providerSpec.label) : L(copy.model)}</span><ArrowUpRight size={16}/>
      </button>
      {open && <dialog className="hp-key" ref={ref} aria-labelledby="hp-key-title"
        onCancel={e => { e.preventDefault(); close(); }}
        onClick={e => { if (e.target === e.currentTarget) close(); }}>
        <div className="om-modal">
          <div className="om-modal-head">
            <h2 id="hp-key-title">{L(copy.key)}</h2>
            <button type="button" className="om-modal-close" onClick={close} aria-label={L(copy.close)}><X size={18}/></button>
          </div>
          <ByokKeyPanel onSaved={close} setupOnly />
        </div>
      </dialog>}
    </nav>
  );
}
