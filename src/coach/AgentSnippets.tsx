import React, { useState } from 'react';
import { accessSnippets } from './accessSnippets';
import { useDshVersion } from './useDshVersion';
import type { Bi } from './types';
import { useLang } from './ui';

const API_LABEL: Bi = {
  en: 'For agents and scripts',
  zh: '给 agent 和脚本',
  ru: 'Для агентов и скриптов',
  es: 'Para agentes y scripts',
};

/** The review page's snippets: same commands and tool names as /developers (accessSnippets.ts). */
export const AgentSnippets: React.FC<{ matchId: string }> = ({ matchId }) => {
  const { lang, L } = useLang();
  const version = useDshVersion();
  const snippets = accessSnippets(matchId, undefined, lang, version).filter((m) => m.lines.length);
  const [tab, setTab] = useState(snippets[0].mode);
  const cur = snippets.find((m) => m.mode === tab)!;
  return (
    <details className="cx-api cx-api-drawer">
      <summary>{L(API_LABEL)}</summary>
      <div className="cx-api-tabs" role="tablist" aria-label={L(API_LABEL)}>
        {snippets.map((m) => (
          <button key={m.mode} type="button" role="tab" aria-selected={tab === m.mode} className={tab === m.mode ? 'is-on' : ''} onClick={() => setTab(m.mode)}>
            {L(m.label)}
          </button>
        ))}
      </div>
      <pre tabIndex={0}><code>{cur.lines.join('\n')}</code></pre>
      <p className="cx-muted">{L(cur.note)}</p>
    </details>
  );
};
