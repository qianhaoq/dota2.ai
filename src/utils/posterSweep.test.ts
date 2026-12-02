/**
 * The old look writes many colours out for a dark ground: light greens, reds and near-whites as text,
 * near-black as a ground. In the poster look the ground is light, so each of those rules needs an answer from
 * the look's tokens — or the text is pale on a pale card, as the scoreboard's score, the hero picker's tiles
 * and the upload box's hints were (#633).
 *
 * This reads the stylesheets and fails for an old rule that has no answer, so a rule added to the old look
 * while both exist cannot go missing in the new one.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contrast } from '../agent/heroHue';

const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const LOOK = "[data-dota2ai-look='poster']";

type Rule = { selectors: string[]; declarations: Record<string, string> };
/** Every rule of a stylesheet; a rule inside @media is read like any other. */
function rulesOf(css: string): Rule[] {
  return [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
    declarations: Object.fromEntries(m[2].split(';').map((d) => d.trim()).filter((d) => d.includes(':')).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim().replace(/\s+/g, ' ')]; })),
  }));
}

const WHITE = '#ffffff';
const RGBA = 'rgba?\\(\\s*(\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)';
const hexOf = (r: string, g: string, b: string) => `#${[r, g, b].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
const alphaOf = (a: string | undefined) => (a === undefined ? 1 : Number(a));

/** A literal text colour that cannot be read on a white card: a pale hex, or a pale rgba that is not nearly clear. */
function paleText(value: string): boolean {
  if (/^#[0-9a-f]{6}$/i.test(value)) return contrast(value, WHITE) < 3;
  const m = value.match(new RegExp(`^${RGBA}$`));
  return m != null && contrast(hexOf(m[1], m[2], m[3]), WHITE) < 3 && alphaOf(m[4]) >= 0.3;
}

const darkStop = (r: string, g: string, b: string, a: string | undefined) => Math.max(Number(r), Number(g), Number(b)) < 60 && alphaOf(a) >= 0.35;
/**
 * A literal ground of near-black: one colour that is dark and mostly opaque, a gradient of dark hex colours,
 * or a gradient with a dark, mostly opaque rgba stop.
 */
function darkGround(value: string): boolean {
  const first = value.match(new RegExp(`^${RGBA}`));
  if (first) return darkStop(first[1], first[2], first[3], first[4]);
  if (/^#[0-9a-f]{6}\b/i.test(value)) return contrast(value.slice(0, 7), WHITE) > 15;
  if (!value.includes('gradient')) return false;
  const hex = value.match(/#[0-9a-f]{6}/gi) ?? [];
  if (hex.length > 0 && hex.every((c) => contrast(c, WHITE) > 15)) return true;
  return [...value.matchAll(new RegExp(RGBA, 'g'))].some((m) => darkStop(m[1], m[2], m[3], m[4]));
}

/**
 * The old look's stylesheets, and where the poster look answers them. A stylesheet of the old look may carry
 * rules of the look too (the top bar's, in coach.css): those are answers, not questions.
 * `pale` / `dark`: at least this many are found; `seen`: ones that were seen unreadable on a page.
 */
const SETS = [
  {
    name: 'the match page',
    old: ['src/agent/agent.css'],
    look: ['src/agent/poster.css'],
    pale: 55,
    dark: 28,
    seen: ['.ag-board-head .is-radiant', '.ag-pick-row button', '.ag-dem-upload-sub', '.ag-focus-check'],
  },
  {
    name: 'the home and player pages and the patch advisor',
    old: ['src/coach/coach.css', 'src/coach/cards.css', 'src/patch/patch.css'],
    look: ['src/coach/poster.css'],
    pale: 8,
    dark: 12,
    seen: ['.hm-code pre', '.cx-search.hm-ford', '.pa-chat', 'button.pa-own'],
  },
  {
    name: 'the DSH panel and conversation tool card',
    old: ['packages/dsh/src/client/dsh-overrides.css'],
    look: [],
    pale: 10,
    dark: 3,
    seen: ['.dota2ai-dsh-error', '.dota2ai-tool-card', '.dota2ai-tool-verdict', '.dota2ai-tool-details pre'],
  },
];

const isLook = (r: Rule) => r.selectors.every((s) => s.startsWith(`${LOOK} `));

/** What the look's rules say of a property for exactly this selector, last word first. */
function answerIn(look: Rule[], selector: string, property: 'color' | 'background'): string | null {
  for (let i = look.length - 1; i >= 0; i -= 1) {
    if (!look[i].selectors.includes(`${LOOK} ${selector}`)) continue;
    const d = look[i].declarations;
    const value = property === 'color' ? d.color : d.background ?? d['background-color'];
    if (value) return value;
  }
  return null;
}

describe.each(SETS)('colours the old look writes for a dark ground: $name', (set) => {
  const old = set.old.flatMap((file) => rulesOf(read(file))).filter((r) => !isLook(r));
  const look = [...set.old, ...set.look].flatMap((file) => rulesOf(read(file))).filter(isLook);
  const answer = (selector: string, property: 'color' | 'background') => answerIn(look, selector, property);

  const paleRules = old.flatMap((r) => (r.declarations.color && paleText(r.declarations.color) ? r.selectors.map((s) => [s, r.declarations.color] as const) : []));
  const darkRules = old.flatMap((r) => {
    const ground = r.declarations.background ?? r.declarations['background-color'];
    return ground && darkGround(ground) ? r.selectors.map((s) => [s, ground] as const) : [];
  });

  it('are found: the lists are not empty by a parsing mistake', () => {
    expect(paleRules.length).toBeGreaterThanOrEqual(set.pale);
    expect(darkRules.length).toBeGreaterThanOrEqual(set.dark);
    const found = [...paleRules, ...darkRules].map(([s]) => s);
    for (const s of set.seen) expect(found, s).toContain(s);
  });

  it('every pale text colour has an answer in the look, from a token', () => {
    const open = paleRules.filter(([s]) => !answer(s, 'color')).map(([s, c]) => `${s} (${c})`);
    expect(open).toEqual([]);
    for (const [s] of paleRules) expect(answer(s, 'color'), s).toMatch(/^var\(--[\w-]+\)$/);
  });

  it('every near-black ground has an answer in the look, from a token', () => {
    const open = darkRules.filter(([s]) => !answer(s, 'background')).map(([s]) => s);
    expect(open).toEqual([]);
    for (const [s] of darkRules) expect(answer(s, 'background'), s).toMatch(/^(var\(--[\w-]+\)|color-mix\(in srgb, var\(--[\w-]+\) \d+%, transparent\)|transparent|none)$/);
  });

  it('a side\'s colour stays that side\'s: green for the Radiant, red for the Dire', () => {
    for (const [s] of paleRules) {
      if (/radiant/.test(s) && !/dire/.test(s)) expect(answer(s, 'color'), s).toBe('var(--radiant)');
      if (/dire/.test(s) && !/radiant/.test(s)) expect(answer(s, 'color'), s).toBe('var(--dire)');
    }
  });

  it('the look\'s own stylesheet for these pages touches nothing with the look off', () => {
    for (const file of set.look) {
      if (file === 'src/agent/poster.css') continue; // its `.pz-*` parts are rendered only in the look
      for (const r of rulesOf(read(file))) {
        if (/^\s*(from|to|\d+%)\s*$/.test(r.selectors.join(','))) continue;
        for (const s of r.selectors) expect(s.startsWith(`${LOOK} `), `${file}: ${s}`).toBe(true);
      }
    }
  });
});

describe('what the answers stand on', () => {
  it('the look\'s own tokens for those signals read on a white card and are light again on a surface in ink', () => {
    const tokens = read('src/styles/tokens.css');
    const block = (selectorPart: string) => {
      const at = tokens.indexOf(selectorPart);
      expect(at, selectorPart).toBeGreaterThanOrEqual(0);
      const open = tokens.indexOf('{', at);
      return Object.fromEntries(tokens.slice(open + 1, tokens.indexOf('}', open)).split(';').map((d) => d.trim()).filter((d) => d.includes(':')).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; })) as Record<string, string>;
    };
    const card = block(`${LOOK} .cx,`);
    const ink = block(`${LOOK} .cx .pz-ink`);
    for (const name of ['--radiant', '--dire', '--good', '--fix', '--ally']) {
      expect(contrast(card[name], WHITE), `${name} on a card`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink[name], WHITE), `${name} in ink is a light colour`).toBeLessThan(3);
    }
  });

  it('the match\'s strip is one of the surfaces in ink: its rule and its class go together', () => {
    expect(read('src/agent/MatchHeroBanner.tsx')).toContain('ag-head ag-banner pz-ink');
    expect(answerIn(rulesOf(read('src/agent/poster.css')), '.ag-head.ag-banner', 'background')).toBe('var(--hero-ink)');
  });
});
