/**
 * The coach's chat (src/agent/agent.css Section 13): rules name only what the chat renders, the colours they
 * pair read on every hero's palette, and the drawer/sheet border-radius holds at responsive breakpoints.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BRAND_HUE, contrast, posterPalette } from '../agent/heroHue';
import hues from '../agent/heroHues.json';

const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8');
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const sheet = read('src/agent/agent.css');
const start = sheet.indexOf('13. Sticky Tactical Coach Studio (.ag-chat)');
const from = sheet.indexOf('*/', start) + 2;
const until = sheet.indexOf('/* ------', from);
const section = noComments(sheet.slice(from, until === -1 ? undefined : until));

/** Every rule of the chat section: its selectors and its declarations. */
const rules = [...section.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => ({
    selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
    declarations: Object.fromEntries(m[2].split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; })) as Record<string, string>,
  }))
  .filter((r) => !r.selectors[0].startsWith('@'));

/** The cascaded declarations of all rules with exactly this selector. */
const rule = (selector: string) => {
  const matched = rules.filter((r) => r.selectors.includes(selector));
  expect(matched.length, selector).toBeGreaterThan(0);
  return Object.assign({}, ...matched.map((r) => r.declarations)) as Record<string, string>;
};

/** The single-layer poster tokens (src/styles/tokens.css), and what each stands for on one hero's palette. */
const tokens = noComments(read('src/styles/tokens.css'));
const lookTokens = (() => {
  const at = tokens.indexOf('.cx,');
  const open = tokens.indexOf('{', at);
  const body = tokens.slice(open + 1, tokens.indexOf('}', open));
  return Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; })) as Record<string, string>;
})();
const palettes = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h));
type Palette = (typeof palettes)[number];

/** A colour as the rule states it (`var(--text)`), resolved on a hero's palette. Unknown stays unknown: it throws. */
function colour(value: string, p: Palette): string {
  const own: Record<string, string> = {
    '--hero': p.hero,
    '--hero-deep': p.heroDeep,
    '--hero-accent': p.heroAccent,
    '--hero-ink': p.ink,
    '--hero-ink-2': p.ink2,
    '--hero-tint': p.tint,
    '--hero-tint-2': p.tint2,
  };
  let v = value;
  for (let i = 0; i < 4; i += 1) {
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    const name = v.match(/^var\((--[\w-]+)\)$/)?.[1];
    if (!name) break;
    v = own[name] ?? lookTokens[name] ?? '';
  }
  throw new Error(`no colour for "${value}"`);
}

describe('the coach chat studio', () => {
  it('has rules to read', () => {
    expect(start).toBeGreaterThan(0);
    expect(rules.length).toBeGreaterThan(20);
  });

  it('names only what the chat renders — the rail itself, and the page\'s button that opens it', () => {
    const chat = read('src/agent/ChatRail.tsx');
    const page = read('src/agent/AgentMatchPage.tsx');
    const named = new Set(rules.flatMap((r) => r.selectors.flatMap((s) => [...s.matchAll(/\.(ag-[\w-]+)/g)].map((m) => m[1]))));
    expect(named.size).toBeGreaterThan(10);
    for (const cls of named) {
      const where = cls.startsWith('ag-chat-fab') ? page : chat;
      expect(where.includes(cls), `.${cls} is not rendered`).toBe(true);
    }
  });

  it('the reader\'s words, the coach\'s answer and the send button read on every hero\'s colours', () => {
    const q = rule('.ag-q');
    const a = rule('.ag-a');
    const send = rule('.ag-chat-form .ag-btn.is-primary');
    const sendHover = rule('.ag-chat-form .ag-btn.is-primary:hover:not(:disabled)');
    const idle = rule('.ag-chat-form .ag-btn:disabled');
    const card = rule('.ag-chat');
    const hint = rule('.ag-suggest p');
    for (const p of palettes) {
      // The reader's own words: crisp light ink on the hero's deep aura, label in luminous hero accent.
      expect(contrast(colour(q.color, p), colour(q.background, p)), `question on ${p.heroDeep}`).toBeGreaterThanOrEqual(10);
      expect(contrast(colour(rule('.ag-q > span').color, p), colour(q.background, p)), `"you" on ${p.heroDeep}`).toBeGreaterThanOrEqual(5.2);
      // The coach's answer keeps crisp light ink on elevated slate.
      expect(contrast(colour('var(--text)', p), colour(a.background, p)), `answer on panel-2`).toBeGreaterThanOrEqual(10);
      // Send: white on the hero's fill, and on heroDeep when hovered.
      expect(contrast(colour(send.color, p), colour(send.background, p)), `send on ${p.hero}`).toBeGreaterThanOrEqual(4.8);
      expect(contrast(colour(send.color, p), colour(sendHover.background, p)), `send, pointed at, on ${p.heroDeep}`).toBeGreaterThanOrEqual(10);
      // With nothing typed the button is quiet on elevated slate, and still legible.
      expect(contrast(colour(idle.color, p), colour(idle.background, p)), `idle send on panel-2`).toBeGreaterThanOrEqual(7);
      // The line above the suggestions, on the panel.
      expect(contrast(colour(hint.color, p), colour(card.background, p)), `hint on the card`).toBeGreaterThanOrEqual(7);
    }
    // A faded button would undo the pairs above.
    expect(idle.opacity).toBe('1');
  });

  it('the drawer keeps its chiseled edge on tablets and uses a bottom half-sheet on mobile', () => {
    const agent = noComments(sheet);
    expect(agent).toMatch(/@media \(max-width: 1120px\) \{[\s\S]*?\.ag-chat \{[^}]*position: fixed;[^}]*border-radius: 16px 0 0 16px;/);
    expect(agent).toMatch(/@media \(max-width: 960px\) \{[\s\S]*?\.ag-chat\.is-drawer \{[^}]*top: auto;[^}]*bottom: 0;[^}]*max-height: min\(64dvh,[^}]*border-radius: 16px 16px 0 0;/);
  });
});
