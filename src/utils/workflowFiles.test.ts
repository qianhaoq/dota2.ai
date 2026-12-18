import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = new URL('../../.github/workflows/', import.meta.url);
const files = readdirSync(DIR).filter(name => /\.ya?ml$/.test(name)).sort();

/**
 * The one-line values of a YAML file written plain (no quotes, not a block): `key: value` and `- value` lines, with
 * the lines of a block (`run: |`) left out. Not a YAML parser — the repo has none — only enough to read the values
 * that a stray colon can break.
 */
export function plainValues(text: string): Array<{ line: number, key: string, value: string }> {
  const out: Array<{ line: number, key: string, value: string }> = [];
  let block = -1;
  text.split('\n').forEach((raw, i) => {
    const indent = raw.search(/\S/);
    if (indent < 0) return;
    if (block >= 0) { if (indent > block) return; block = -1; }
    if (raw.trimStart().startsWith('#')) return;
    const m = /^(\s*(?:- )?)([A-Za-z_][\w.-]*):(?:\s+(.*))?$/.exec(raw);
    if (!m) return;
    const value = (m[3] ?? '').trim();
    // A block's own lines are indented further than the key that opens it (a `- key: |` item counts from its dash).
    if (/^[|>][+-]?\d*(\s+#.*)?$/.test(value)) { block = indent; return; }
    if (!value || /^['"[{&*!]/.test(value)) return;
    // What follows " #" is a comment, as most of these files use it after a pinned action.
    out.push({ line: i + 1, key: m[2], value: value.replace(/\s+#.*$/, '') });
  });
  return out;
}

describe('the workflow files', () => {
  it('reads plain values and leaves blocks alone', () => {
    const text = [
      'name: Midway Update',
      'on:',
      '  schedule:',
      "    - cron: '40 3 * * *'",
      'jobs:',
      '  update:',
      '    steps:',
      '      - name: Say where it stopped, on the drift issue',
      '        run: |',
      '          title="chore(pve): moved"',
      '          echo "a: b"',
      '      - run: echo "The pin is current: no pull request."',
      '      - name: After a block',
      '        if: steps.move.outputs.changed == \'true\'',
      '        uses: actions/checkout@v4 # pinned: v4',
    ].join('\n');
    expect(plainValues(text).map(v => `${v.line} ${v.key}=${v.value}`)).toEqual([
      '1 name=Midway Update',
      '8 name=Say where it stopped, on the drift issue',
      '12 run=echo "The pin is current: no pull request."',
      '13 name=After a block',
      "14 if=steps.move.outputs.changed == 'true'",
      '15 uses=actions/checkout@v4',
    ]);
  });

  // GitHub refuses the whole file for one such line, and says so only as a failed run named after the file: the
  // schedule never fires and nothing is dispatched. midway-update.yml was merged that way (#784).
  it.each(files)('%s has no plain value with a colon that starts a mapping', (name) => {
    const broken = plainValues(readFileSync(new URL(name, DIR), 'utf8'))
      // "a: b" inside a plain value starts a mapping where none may be; a value ending in ":" does too.
      .filter(v => /: |:$/.test(v.value))
      .map(v => `${name}:${v.line} ${v.key}: ${v.value}`);
    expect(broken).toEqual([]);
  });

  it('holds the PVE update workflow to the triggers it is run by', () => {
    const text = readFileSync(new URL('midway-update.yml', DIR), 'utf8');
    expect(text).toMatch(/\non:\n  schedule:\n(?:\s+#.*\n)*\s+- cron: '40 3 \* \* \*'\n  workflow_dispatch:\n/);
  });
});
