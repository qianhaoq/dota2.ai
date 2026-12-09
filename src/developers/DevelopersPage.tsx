import React from 'react';
import { useNavigate } from 'react-router-dom';
import { AccessModes } from '../coach/HomeBlocks';
import { HomeFeedback } from '../coach/HomeFeedback';
import { ByokKeyPanel } from '../coach/OwnModel';
import { Shell } from '../coach/Shell';
import type { Bi } from '../coach/types';
import { useLang } from '../coach/ui';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';

const EXAMPLE_MATCH = '9091400302';

const T = {
  title: {
    en: 'Run dota2.ai locally, with your own key, or via MCP & CLI',
    zh: '桌面端、自有 Key、MCP 与 CLI 接入指南',
    ru: 'Локальный запуск, свой ключ, MCP и CLI',
    es: 'Ejecuta dota2.ai en local, con tu clave o vía MCP y CLI',
  },
  sub: {
    en: 'Everything you need to run unlimited replay reviews on DeepSeek Harness, configure browser-local DeepSeek BYOK, or connect external AI agents.',
    zh: '这里汇总了 DeepSeek Harness 桌面插件安装、浏览器本地 DeepSeek BYOK 配置，以及 Claude Code / Codex / CLI / HTTP API 的接入命令。',
    ru: 'Всё для безлимитных разборов через DeepSeek Harness, настройки своего ключа BYOK или подключения ИИ-агентов через MCP и CLI.',
    es: 'Todo lo necesario para análisis ilimitados en DeepSeek Harness, BYOK local en tu navegador o conexión por MCP y CLI.',
  },
} satisfies Record<string, Bi>;

export const DevelopersPage: React.FC = () => {
  const { lang, L } = useLang();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const navigate = useNavigate();

  return (
    <Shell wide>
      <header className="st-page-head">
        <h1>{L(T.title)}</h1>
        <p>{L(T.sub)}</p>
      </header>
      {!inDsh && (
        <section style={{ marginBottom: '20px' }}>
          <ByokKeyPanel />
        </section>
      )}
      <AccessModes matchId={EXAMPLE_MATCH} onWeb={() => navigate(`/?lang=${lang}`)} />
      {!inDsh && <HomeFeedback />}
    </Shell>
  );
};
