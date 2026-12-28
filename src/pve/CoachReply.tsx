import React from 'react';
import type { AdvisorEvidence } from '../agent/api';
import { useLang, type Lang } from '../coach/ui';
import type { Hero } from './api';
import { Inventory } from './BattleView';
import { battlesFor, combat, counters, encounters, equipmentRecord, toolKeys } from './combat';
import { clearsFor, nameOf } from './guide';
import { GuideIcon, Icon, words } from './ui';

/** Render inline Markdown (**bold** and `code`) as safe React nodes without dangerouslySetInnerHTML. */
function renderInline(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  if (parts.length === 1) return text;
  return parts.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return <strong key={i}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return <code key={i}>{tok.slice(1, -1)}</code>;
    }
    return tok;
  });
}

const BULLET_RE = /^\s*[-*•]\s+(.*)$/;
const ORDERED_RE = /^\s*\d+[.)]\s+(.*)$/;
const HEADING_RE = /^#{1,4}\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx];
  const sep = lines[idx + 1];
  if (!header.includes('|') || !TABLE_SEP_RE.test(sep)) return false;
  return splitTableRow(header).length >= 2;
}

// Renders both live AI Markdown (headings, pipe tables, bullet/numbered lists, bold, inline code)
// and structured counter-tool cards (collapsing secondary counter-tool cards cleanly while
// keeping general AI prose, tables and lists fully visible).
export function CoachReply({ answer }: { answer: string }) {
  const { L } = useLang();
  const toolFor = (line: string) => toolKeys.find(key => line.startsWith(L(counters[key].name) + ' · '));
  const blocks = answer.trim().split(/\n{2,}/).filter(Boolean);

  const renderLines = (lines: string[], keyPrefix: string) => {
    const out: React.ReactNode[] = [];
    let idx = 0;
    while (idx < lines.length) {
      const line = lines[idx];
      if (isTableStart(lines, idx)) {
        const headers = splitTableRow(lines[idx]);
        idx += 2; // Skip header + separator row.
        const bodyRows: string[][] = [];
        while (idx < lines.length && lines[idx].includes('|') && !HEADING_RE.test(lines[idx])) {
          const cells = splitTableRow(lines[idx]);
          if (cells.length >= 2) bodyRows.push(cells);
          else break;
          idx += 1;
        }
        out.push(
          <div key={`${keyPrefix}-tbl-${idx}`} className="mw-md-table-wrap">
            <table className="mw-md-table">
              <thead>
                <tr>
                  {headers.map((h, ci) => <th key={ci} scope="col">{renderInline(h)}</th>)}
                </tr>
              </thead>
              {bodyRows.length > 0 && (
                <tbody>
                  {bodyRows.map((row, ri) => (
                    <tr key={ri}>
                      {headers.map((_, ci) => <td key={ci}>{renderInline(row[ci] ?? '')}</td>)}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>,
        );
        continue;
      }
      const heading = HEADING_RE.exec(line);
      if (heading) {
        out.push(<h4 key={`${keyPrefix}-h-${idx}`} className="mw-md-h">{renderInline(heading[1])}</h4>);
        idx += 1;
        continue;
      }
      if (BULLET_RE.test(line)) {
        const items: string[] = [];
        while (idx < lines.length && BULLET_RE.test(lines[idx])) {
          items.push(BULLET_RE.exec(lines[idx])![1]);
          idx += 1;
        }
        out.push(
          <ul key={`${keyPrefix}-ul-${idx}`} className="mw-md-list">
            {items.map((txt, j) => {
              const item = toolFor(txt);
              return <li key={j} className={item ? 'mw-tip-item' : undefined}>
                {item && <GuideIcon id={'i-' + item} />}{renderInline(txt)}
              </li>;
            })}
          </ul>,
        );
        continue;
      }
      if (ORDERED_RE.test(line)) {
        const items: string[] = [];
        while (idx < lines.length && ORDERED_RE.test(lines[idx])) {
          items.push(ORDERED_RE.exec(lines[idx])![1]);
          idx += 1;
        }
        out.push(
          <ol key={`${keyPrefix}-ol-${idx}`} className="mw-md-list">
            {items.map((txt, j) => {
              const item = toolFor(txt);
              return <li key={j} className={item ? 'mw-tip-item' : undefined}>
                {item && <GuideIcon id={'i-' + item} />}{renderInline(txt)}
              </li>;
            })}
          </ol>,
        );
        continue;
      }
      const item = toolFor(line);
      out.push(
        <p key={`${keyPrefix}-p-${idx}`} className={item ? 'mw-tip-item' : undefined}>
          {item && <GuideIcon id={'i-' + item} />}{renderInline(line)}
        </p>,
      );
      idx += 1;
    }
    return out;
  };

  return <div className="mw-answer">
    {blocks.map((part, i) => {
      const rawLines = part.split('\n').filter((l) => l.trim().length > 0);
      if (!rawLines.length) return null;
      const [title, ...lines] = rawLines;
      const hasTable = rawLines.some((_, idx) => isTableStart(rawLines, idx));
      const isMdBlock = hasTable || HEADING_RE.test(title) || BULLET_RE.test(title) || ORDERED_RE.test(title)
        || lines.some((l) => HEADING_RE.test(l) || BULLET_RE.test(l) || ORDERED_RE.test(l));
      if (isMdBlock) {
        return <div key={i} className="mw-md-block">{renderLines(rawLines, `b${i}`)}</div>;
      }
      if (!lines.length) {
        const item = toolFor(title);
        return <p key={i} className={item ? 'mw-tip-item' : undefined}>
          {item && <GuideIcon id={'i-' + item} />}{renderInline(title)}
        </p>;
      }
      const tool = toolFor(title);
      const hasLineTool = lines.some((l) => Boolean(toolFor(l)));
      if (tool || hasLineTool) {
        const heading = <strong>{tool && <GuideIcon id={'i-' + tool} />}{renderInline(title)}</strong>;
        const body = <div className="mw-tip-body">
          {lines.map((line, j) => {
            const item = toolFor(line);
            return <p key={j} className={item ? 'mw-tip-item' : undefined}>
              {item && <GuideIcon id={'i-' + item} />}{renderInline(line)}
            </p>;
          })}
        </div>;
        if (i === 0 || !tool || lines.length === 1 || lines[0].includes(' → ')) {
          return <div key={i} className="mw-tip">{heading}{body}</div>;
        }
        return <details className="mw-tip" key={i}>
          <summary>{heading}<Icon name="down" size={16} /></summary>
          {body}
        </details>;
      }
      // Plain multi-line AI prose: leave fully readable (never hide inside a closed <details>).
      return <div key={i} className="mw-md-block">{renderLines(rawLines, `p${i}`)}</div>;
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

// A verified equipment snapshot answers the question directly. Keep it
// usable beside the answer, with other records available on demand.
export function CoachSources({ rows, label, summary, hero, verifiedId }: {
  rows: AdvisorEvidence[]; label: (kind: AdvisorEvidence['kind']) => string;
  summary:string; hero: Hero; verifiedId: string | null;
}) {
  const { lang } = useLang();
  const kits:React.ReactElement[] = [], records:React.ReactElement[] = [];
  rows.forEach((row,i)=>{
    const fight = citedFight(row, verifiedId, hero, lang);
    const source = <CoachSource key={i} row={row} label={label(row.kind)} fight={fight}/>;
    if (fight) kits.push(source);
    else records.push(source);
  });
  return <>
    {kits}
    {records.length>0 && <details className="mw-citations">
      <summary>{summary} · {records.length}<Icon name="down" size={15}/></summary>
      {records}
    </details>}
  </>;
}

function CoachSource({row,label,fight}:{
  row: AdvisorEvidence; label:string; fight:ReturnType<typeof citedFight>;
}) {
  const { L } = useLang();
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
