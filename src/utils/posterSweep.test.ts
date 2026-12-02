/**
 * The old look writes many colours out for a dark ground: light greens, reds and near-whites as text,
 * near-black as a ground (src/agent/agent.css). In the poster look the ground is light, so each of those rules
 * needs an answer from the look's tokens (src/agent/poster.css, section 0 and the rules after it) — or the
 * text is pale on a pale card, as the scoreboard's score and the hero picker's tiles were (#633).
 *
 * This reads both stylesheets and fails for an old rule that has no answer, so a rule added to the old look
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
/** A literal text colour that cannot be read on a white card. */
const paleText = (value: string) => /^#[0-9a-f]{6}$/i.test(value) && contrast(value, WHITE) < 3;
/** A literal ground of near-black: one colour that is dark and mostly opaque, or a gradient of such colours. */
function darkGround(value: string): boolean {
  const rgba = value.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
  if (rgba) return Math.max(Number(rgba[1]), Number(rgba[2]), Number(rgba[3])) < 60 && (rgba[4] === undefined ? 1 : Number(rgba[4])) >= 0.35;
  if (/^#[0-9a-f]{6}\b/i.test(value)) return contrast(value.slice(0, 7), WHITE) > 15;
  if (value.includes('gradient')) {
    const stops = value.match(/#[0-9a-f]{6}/gi) ?? [];
    return stops.length > 0 && stops.every((c) => contrast(c, WHITE) > 15);
  }
  return false;
}

const old = rulesOf(read('src/agent/agent.css'));
const look = rulesOf(read('src/agent/poster.css'));

/** What the look says of a property for exactly this selector, last word first. */
function answer(selector: string, property: 'color' | 'background'): string | null {
  for (let i = look.length - 1; i >= 0; i -= 1) {
    if (!look[i].selectors.includes(`${LOOK} ${selector}`)) continue;
    const d = look[i].declarations;
    const value = property === 'color' ? d.color : d.background ?? d['background-color'];
    if (value) return value;
  }
  return null;
}

const paleRules = old.flatMap((r) => (r.declarations.color && paleText(r.declarations.color) ? r.selectors.map((s) => [s, r.declarations.color] as const) : []));
const darkRules = old.flatMap((r) => {
  const ground = r.declarations.background ?? r.declarations['background-color'];
  return ground && darkGround(ground) ? r.selectors.map((s) => [s, ground] as const) : [];
});

describe('colours the old look writes for a dark ground', () => {
  it('are found: the lists are not empty by a parsing mistake', () => {
    expect(paleRules.length).toBeGreaterThan(50);
    expect(darkRules.length).toBeGreaterThan(25);
    // Two that were seen pale on the page before this was written.
    expect(paleRules.map(([s]) => s)).toContain('.ag-board-head .is-radiant');
    expect(darkRules.map(([s]) => s)).toContain('.ag-pick-row button');
  });

  it('every pale text colour has an answer in the look, from a token', () => {
    const open = paleRules.filter(([s]) => !answer(s, 'color')).map(([s, c]) => `${s} (${c})`);
    expect(open).toEqual([]);
    for (const [s] of paleRules) expect(answer(s, 'color'), s).toMatch(/^var\(--[\w-]+\)$/);
  });

  it('every near-black ground has an answer in the look, from a token', () => {
    const open = darkRules.filter(([s]) => !answer(s, 'background')).map(([s]) => s);
    expect(open).toEqual([]);
    for (const [s] of darkRules) expect(answer(s, 'background'), s).toMatch(/^(var\(--[\w-]+\)|color-mix\(in srgb, var\(--[\w-]+\) \d+%, transparent\)|transparent)$/);
  });

  it('a side\'s colour stays that side\'s: green for the Radiant, red for the Dire', () => {
    for (const [s] of paleRules) {
      if (/radiant/.test(s) && !/dire/.test(s)) expect(answer(s, 'color'), s).toBe('var(--radiant)');
      if (/dire/.test(s) && !/radiant/.test(s)) expect(answer(s, 'color'), s).toBe('var(--dire)');
    }
  });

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
    expect(answer('.ag-head.ag-banner', 'background')).toBe('var(--hero-ink)');
  });
});
