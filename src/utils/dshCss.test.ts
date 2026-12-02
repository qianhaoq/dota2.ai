/**
 * The DSH plugin shows the same app, but its build turns a component's `import './x.css'` into text and installs
 * nothing: the panel injects one combined stylesheet itself (packages/dsh/src/client/index.tsx). A stylesheet a
 * component imports and the panel does not carry leaves that component unstyled in DSH (Codex on #637: the
 * poster's). So the panel's list is held to the app's own imports.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const PANEL = 'packages/dsh/src/client/index.tsx';
/** The standalone site's page shell (reset, body ground): the DSH host has its own page. */
const SITE_ONLY = new Set(['src/index.css']);

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

/** The stylesheets the app's components import for their effect, as repo paths. */
function appStylesheets(): string[] {
  const found = new Set<string>();
  for (const file of sources(resolve(ROOT, 'src'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^\s*import\s+['"]([^'"]+\.css)['"];?\s*$/gm)) {
      found.add(relative(ROOT, resolve(dirname(file), m[1])));
    }
  }
  return [...found].sort();
}

describe('the DSH panel carries every stylesheet of the app', () => {
  const panel = readFileSync(resolve(ROOT, PANEL), 'utf8');
  const imported = new Map<string, string>();
  for (const m of panel.matchAll(/^import\s+(\w+)\s+from\s+['"]([^'"]+\.css)['"];?\s*$/gm)) {
    imported.set(relative(ROOT, resolve(dirname(resolve(ROOT, PANEL)), m[2])), m[1]);
  }
  const combined = panel.match(/const COMBINED_CSS = \[([^\]]*)\]/)?.[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];

  it('finds the app\'s stylesheets and the panel\'s list', () => {
    expect(appStylesheets()).toEqual(expect.arrayContaining(['src/agent/agent.css', 'src/agent/poster.css', 'src/coach/coach.css', 'src/styles/tokens.css']));
    expect(combined.length).toBeGreaterThanOrEqual(6);
  });

  it('each one a component imports is imported by the panel as text and is in the stylesheet it injects', () => {
    for (const sheet of appStylesheets()) {
      if (SITE_ONLY.has(sheet)) continue;
      const name = imported.get(sheet);
      expect(name, `${sheet} is imported by a component but not by ${PANEL}`).toBeTruthy();
      expect(combined, `${sheet} (${name}) is imported by ${PANEL} but not in COMBINED_CSS`).toContain(name);
    }
  });

  it('and nothing the panel imports is left out of what it injects', () => {
    for (const [sheet, name] of imported) expect(combined, sheet).toContain(name);
    // The tokens come first: every other sheet reads them.
    expect(combined[0]).toBe(imported.get('src/styles/tokens.css'));
  });
});
