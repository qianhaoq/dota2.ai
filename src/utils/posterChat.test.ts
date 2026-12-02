/**
 * The coach's chat in the poster look (#633): the same component, restyled by rules in src/agent/poster.css.
 * The rules touch nothing outside the look, name only what the chat renders, and the colours they pair read
 * on every hero's palette.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BRAND_HUE, contrast, posterPalette } from '../agent/heroHue';
import hues from '../agent/heroHues.json';

const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8');
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const LOOK = "[data-dota2ai-look='poster']";
const sheet = read('src/agent/poster.css');
const start = sheet.indexOf("4. The coach's chat");
const from = sheet.indexOf('*/', start) + 2;
// The section ends where the next numbered section's banner begins (or with the file).
const until = sheet.indexOf('/* ------', from);
const section = noComments(sheet.slice(from, until === -1 ? undefined : until));

/** Every rule of the section: its selectors and its declarations. A rule inside @media is read like any other. */
const rules = [...section.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => ({
    selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
    declarations: Object.fromEntries(m[2].split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; })) as Record<string, string>,
  }))
  .filter((r) => !r.selectors[0].startsWith('@'));

/** The declarations of the rule with exactly this selector (the first, outside any narrowing by width). */
const rule = (selector: string) => {
  const found = rules.find((r) => r.selectors.includes(`${LOOK} ${selector}`));
  expect(found, selector).toBeTruthy();
  return found!.declarations;
};

/** The look's tokens (src/styles/tokens.css), and what each stands for on one hero's palette. */
const tokens = noComments(read('src/styles/tokens.css'));
const lookTokens = (() => {
  const at = tokens.indexOf(`${LOOK} .cx,`);
  const open = tokens.indexOf('{', at);
  const body = tokens.slice(open + 1, tokens.indexOf('}', open));
  return Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; })) as Record<string, string>;
})();
const palettes = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h));
type Palette = (typeof palettes)[number];

/** A colour as the rule states it (`var(--text)`), resolved on a hero's palette. Unknown stays unknown: it throws. */
function colour(value: string, p: Palette): string {
  const own: Record<string, string> = { '--hero': p.hero, '--hero-deep': p.heroDeep, '--hero-ink': p.ink, '--hero-ink-2': p.ink2, '--hero-tint': p.tint, '--hero-tint-2': p.tint2 };
  let v = value;
  for (let i = 0; i < 4; i += 1) {
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    const name = v.match(/^var\((--[\w-]+)\)$/)?.[1];
    if (!name) break;
    v = own[name] ?? lookTokens[name] ?? '';
  }
  throw new Error(`no colour for "${value}"`);
}

describe('the chat in the poster look', () => {
  it('has rules to read', () => {
    expect(start).toBeGreaterThan(0);
    expect(rules.length).toBeGreaterThan(20);
  });

  it('every rule is the look\'s own: with the look off the chat is as it was', () => {
    for (const r of rules) for (const s of r.selectors) expect(s.startsWith(`${LOOK} `), s).toBe(true);
  });

  it('names only what the chat renders — the rail itself, and the page\'s button that opens it', () => {
    const chat = read('src/agent/ChatRail.tsx');
    const page = read('src/agent/AgentMatchPage.tsx');
    const named = new Set(rules.flatMap((r) => r.selectors.flatMap((s) => [...s.matchAll(/\.(ag-[\w-]+)/g)].map((m) => m[1]))));
    expect(named.size).toBeGreaterThan(10);
    for (const cls of named) {
      const where = cls === 'ag-chat-fab' ? page : chat;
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
      // The reader's own words: the card's white on the ink, their label in the tint.
      expect(contrast(colour(q.color, p), colour(q.background, p)), `question on ${p.ink}`).toBeGreaterThanOrEqual(7);
      expect(contrast(colour(rule('.ag-q > span').color, p), colour(q.background, p)), `"you" on ${p.ink}`).toBeGreaterThanOrEqual(7);
      // The coach's answer keeps the page's text colour, on the lighter tint.
      expect(contrast(colour('var(--text)', p), colour(a.background, p)), `answer on ${p.tint2}`).toBeGreaterThanOrEqual(7);
      // Send: white on the hero's colour, and on its ink when pointed at.
      expect(contrast(colour(send.color, p), colour(send.background, p)), `send on ${p.hero}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(send.color, p), colour(sendHover.background, p)), `send, pointed at, on ${p.ink}`).toBeGreaterThanOrEqual(7);
      // With nothing typed the button is quiet, and still legible.
      expect(contrast(colour(idle.color, p), colour(idle.background, p)), `idle send on ${p.tint}`).toBeGreaterThanOrEqual(4.5);
      // The line above the suggestions, on the card.
      expect(contrast(colour(hint.color, p), colour(card.background, p)), `hint on the card`).toBeGreaterThanOrEqual(4.5);
    }
    // A faded button would undo the pairs above.
    expect(idle.opacity).toBe('1');
  });

  it('the drawer keeps its square edge against the screen, and a phone gets the whole screen', () => {
    const narrowed = [...section.matchAll(/@media \(max-width: (\d+)px\) \{\s*\[data-dota2ai-look='poster'\] \.ag-chat \{\s*border-radius: ([^;]+);/g)].map((m) => [Number(m[1]), m[2]]);
    expect(narrowed).toEqual([[1120, '28px 0 0 28px'], [520, '0']]);
    // The same widths at which the chat itself becomes a drawer and then a full screen (agent.css).
    const agent = noComments(read('src/agent/agent.css'));
    expect(agent).toMatch(/@media \(max-width: 1120px\) \{[\s\S]*?\.ag-chat \{\s*position: fixed;/);
    expect(agent).toMatch(/@media \(max-width: 520px\) \{\s*\.ag-chat \{[^}]*border-radius: 0;/);
  });
});
