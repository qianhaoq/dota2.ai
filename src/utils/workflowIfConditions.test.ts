import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * GitHub rejects a whole workflow file when an `if:` reads the `secrets` context: no job of it ever starts, on any
 * trigger, and every push to any branch records a failed run named after the file. `eval-tier1.yml` was merged
 * that way and never ran. A pull request's own checks do not show it, so the files are read here.
 */
const WORKFLOWS = join(__dirname, '../../.github/workflows');

type Condition = { line: number; expr: string };

/** Every `if:` of a workflow file, a block one (`if: >-`) joined into a single expression. Text inside any other block (`run: |`) is not YAML and is skipped. */
function ifConditions(yml: string): Condition[] {
  const lines = yml.split('\n');
  const found: Condition[] = [];
  for (let i = 0; i < lines.length; i++) {
    const key = lines[i].match(/^(\s*)(- )?([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!key) continue;
    const column = key[1].length + (key[2] ? 2 : 0);
    const value = key[4];
    const block = /^[>|][+-]?\s*$/.test(value);
    const body: string[] = [];
    if (block) {
      while (i + 1 < lines.length && (lines[i + 1].trim() === '' || lines[i + 1].match(/^\s*/)![0].length > column)) {
        i += 1;
        body.push(lines[i].trim());
      }
    }
    if (key[3] === 'if') found.push({ line: i + 1 - body.length, expr: block ? body.join(' ').trim() : value });
  }
  return found;
}

const readsSecrets = (c: Condition) => /\bsecrets\s*[.[]/.test(c.expr);

describe('workflow `if:` conditions', () => {
  it('finds a condition that reads `secrets`, on one line or in a block, and leaves script text alone', () => {
    const sample = [
      'jobs:',
      '  a:',
      '    if: >-',
      "      github.event_name != 'pull_request' ||",
      "      secrets.TOKEN != ''",
      '    steps:',
      '      - name: one',
      "        if: steps.x.outputs.ok == 'true' && secrets.KEY != ''",
      '        run: |',
      '          echo "if: secrets.NOT_YAML"',
      '      - if: env.KEY != \'\'',
      '        run: echo ok',
    ].join('\n');
    const all = ifConditions(sample);
    expect(all.map((c) => c.line)).toEqual([3, 8, 11]);
    expect(all.filter(readsSecrets).map((c) => c.line)).toEqual([3, 8]);
  });

  it('no workflow reads `secrets` in an `if:` (it would stop the whole file from running)', () => {
    const files = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).sort();
    expect(files).toContain('eval-tier1.yml');
    const offenders: string[] = [];
    let conditions = 0;
    for (const file of files) {
      for (const c of ifConditions(readFileSync(join(WORKFLOWS, file), 'utf8'))) {
        conditions += 1;
        if (readsSecrets(c)) offenders.push(`${file}:${c.line}  if: ${c.expr}`);
      }
    }
    expect(conditions).toBeGreaterThan(20);
    expect(offenders).toEqual([]);
  });

  it('eval-tier1 asks the guard step whether the GCS key is set, and gives the key to that step only', () => {
    const yml = readFileSync(join(WORKFLOWS, 'eval-tier1.yml'), 'utf8');
    const auth = ifConditions(yml).find((c) => c.expr.includes('has_gcs_key'));
    expect(auth?.expr).toBe("steps.guard.outputs.has_key == 'true' && steps.guard.outputs.has_gcs_key == 'true'");
    expect(yml).toMatch(/echo "has_gcs_key=\$\(\[ -n "\$GCP_EVAL_SA_KEY" \] && echo "true" \|\| echo "false"\)" >> "\$GITHUB_OUTPUT"/);
    // Two places only: the guard step's own env, and the input of the step that logs in. Never the job's env, which every step (npm ci included) would see.
    expect(yml.match(/secrets\.GCP_EVAL_SA_KEY \}\}/g)).toHaveLength(2);
    const jobEnv = yml.slice(yml.indexOf('    env:\n'), yml.indexOf('    steps:\n'));
    expect(jobEnv).not.toContain('GCP_EVAL_SA_KEY');
  });
});
