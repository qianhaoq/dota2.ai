import React from 'react';
import { splitClockSegments } from '../agent/reviewShareCard';

export type ProseLang = 'en' | 'zh' | 'ru' | 'es';

export interface InlineProseOptions {
  onJumpTime?: (sec: number) => void;
  jumpTitle?: (clock: string) => string;
  lang?: ProseLang;
}

const DEFAULT_JUMP_TITLE: Record<ProseLang, string> = {
  en: 'Jump to {clock} on tactical map',
  zh: '在战术地图上查看 {clock} 附近轨迹',
  ru: 'Показать {clock} на тактической карте',
  es: 'Ir a {clock} en el mapa táctico',
};

// Matches either inline code (`...`) or bold (**...**) without crossing newlines.
const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n](?:[^*\n]*?[^*\n])?\*\*)/g;

function renderClockText(text: string, opts: InlineProseOptions, keyPrefix: string): React.ReactNode {
  if (!text || !opts.onJumpTime) return text;
  const parts = splitClockSegments(text);
  if (parts.length <= 1 && parts[0]?.kind !== 'clock') return text;
  const lang: ProseLang = opts.lang === 'zh' || opts.lang === 'ru' || opts.lang === 'es' ? opts.lang : 'en';
  const titleFor = opts.jumpTitle ?? ((clock: string) => DEFAULT_JUMP_TITLE[lang].replace('{clock}', clock));
  const onJump = opts.onJumpTime;
  return parts.map((seg, idx) => (
    seg.kind === 'clock' ? (
      <button
        key={`${keyPrefix}-c-${idx}`}
        type="button"
        className="ag-clock-jump"
        title={titleFor(seg.text)}
        aria-label={titleFor(seg.text)}
        onClick={() => onJump(seg.sec)}
      >
        {seg.text}
      </button>
    ) : (
      <React.Fragment key={`${keyPrefix}-t-${idx}`}>{seg.text}</React.Fragment>
    )
  ));
}

/**
 * Pure-React inline prose renderer (zero `dangerouslySetInnerHTML`, no wrapper `<p>`).
 * Supports `**bold**`, `` `inline code` ``, and optional clickable `.ag-clock-jump` buttons.
 */
export function renderInlineProse(text: string, opts: InlineProseOptions = {}): React.ReactNode {
  if (!text) return '';
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let tokenIdx = 0;
  INLINE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    const start = match.index;
    const raw = match[0];
    if (start > cursor) {
      nodes.push(
        <React.Fragment key={`p-${tokenIdx++}`}>
          {renderClockText(text.slice(cursor, start), opts, `p-${tokenIdx}`)}
        </React.Fragment>,
      );
    }
    if (raw.startsWith('`') && raw.endsWith('`')) {
      nodes.push(<code key={`code-${tokenIdx++}`} className="cp-code">{raw.slice(1, -1)}</code>);
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      const inner = raw.slice(2, -2);
      nodes.push(
        <strong key={`b-${tokenIdx++}`}>
          {renderClockText(inner, opts, `b-${tokenIdx}`)}
        </strong>,
      );
    }
    cursor = start + raw.length;
  }

  if (nodes.length === 0) {
    return renderClockText(text, opts, 'plain');
  }
  if (cursor < text.length) {
    nodes.push(
      <React.Fragment key={`tail-${tokenIdx++}`}>
        {renderClockText(text.slice(cursor), opts, `tail-${tokenIdx}`)}
      </React.Fragment>,
    );
  }
  return nodes;
}

type ProseBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'p'; lines: string[] };

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const UL_ITEM_RE = /^\s*[-*•]\s+(.+)$/;
const OL_ITEM_RE = /^\s*\d+[.)]\s+(.+)$/;

function parseProseBlocks(text: string): ProseBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ProseBlock[] = [];
  let para: string[] = [];
  let listKind: 'ul' | 'ol' | null = null;
  let listItems: string[] = [];

  const flushPara = () => {
    if (para.length > 0) {
      blocks.push({ kind: 'p', lines: para });
      para = [];
    }
  };
  const flushList = () => {
    if (listKind && listItems.length > 0) {
      blocks.push({ kind: listKind, items: listItems });
    }
    listKind = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }

    const hMatch = HEADING_RE.exec(trimmed);
    if (hMatch) {
      flushPara();
      flushList();
      const level = Math.min(3, hMatch[1].length) as 1 | 2 | 3;
      blocks.push({ kind: 'heading', level, text: hMatch[2].trim() });
      continue;
    }

    const ulMatch = UL_ITEM_RE.exec(rawLine);
    if (ulMatch) {
      flushPara();
      if (listKind !== 'ul') {
        flushList();
        listKind = 'ul';
      }
      listItems.push(ulMatch[1].trim());
      continue;
    }

    const olMatch = OL_ITEM_RE.exec(rawLine);
    if (olMatch) {
      flushPara();
      if (listKind !== 'ol') {
        flushList();
        listKind = 'ol';
      }
      listItems.push(olMatch[1].trim());
      continue;
    }

    flushList();
    para.push(rawLine);
  }

  flushPara();
  flushList();
  return blocks;
}

export interface CoachProseProps {
  text: string;
  onJumpTime?: (sec: number) => void;
  jumpTitle?: (clock: string) => string;
  lang?: ProseLang;
  className?: string;
}

/**
 * Pure-React lightweight Markdown renderer for coaching answers (ChatRail & PatchAdvisor).
 * Supports paragraphs, `#`–`###` headings (normalized to avoid heading-level skips under `<h2>`),
 * unordered & ordered lists, bold, inline code, and optional clickable match-clock jumps.
 */
export const CoachProse: React.FC<CoachProseProps> = ({ text, onJumpTime, jumpTitle, lang = 'en', className }) => {
  if (!text) return null;
  const blocks = parseProseBlocks(text);
  if (blocks.length === 0) return null;
  const opts: InlineProseOptions = { onJumpTime, jumpTitle, lang };

  // Normalize heading depth relative to the shallowest heading in this message so `<h2>` -> `<h3>` never skips a level.
  const headingLevels = blocks.filter((b): b is Extract<ProseBlock, { kind: 'heading' }> => b.kind === 'heading').map((b) => b.level);
  const minHeadingLevel = headingLevels.length > 0 ? Math.min(...headingLevels) : 1;

  return (
    <div className={className ? `cp-prose ${className}` : 'cp-prose'}>
      {blocks.map((block, idx) => {
        if (block.kind === 'heading') {
          const depth = Math.min(5, 3 + (block.level - minHeadingLevel));
          const cls = `cp-h cp-h${block.level}`;
          const content = renderInlineProse(block.text, opts);
          if (depth === 3) return <h3 key={idx} className={cls}>{content}</h3>;
          if (depth === 4) return <h4 key={idx} className={cls}>{content}</h4>;
          return <h5 key={idx} className={cls}>{content}</h5>;
        }
        if (block.kind === 'ul') {
          return (
            <ul key={idx} className="cp-list">
              {block.items.map((item, j) => (
                <li key={j}>{renderInlineProse(item, opts)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ol') {
          return (
            <ol key={idx} className="cp-list">
              {block.items.map((item, j) => (
                <li key={j}>{renderInlineProse(item, opts)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={idx}>
            {block.lines.map((line, j) => (
              <React.Fragment key={j}>
                {j > 0 && '\n'}
                {renderInlineProse(line, opts)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
};
