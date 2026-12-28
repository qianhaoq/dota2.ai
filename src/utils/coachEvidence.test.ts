import { it, expect, describe } from 'vitest';
import { checkCoachSources, checkCoachStudy } from '../../scripts/eval-coach.mjs';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { abilityAudit, linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const readTrace = () => linkHeroNames(JSON.parse(gunzipSync(readFileSync('packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
describe('review evidence, independent of a preferred coaching answer', () => {
  it('checks the whole offline deck and names each outstanding study', () => {
    expect(checkCoachSources()).toEqual({ prompts: 27, probes: 26, failed: [], pending: ['D17'], fullPvPReplays: 2 });
  });
  it('D17 only fetches chosen public matches, with an independent read and a fallback', async () => {
    expect(await checkCoachStudy()).toEqual({ prompts:27, probes:27, failed:[], pending:[], fullPvPReplays:2 });
  });

  it('separates a shared stun interval from Roar and withdraws its duration when samples vanish', () => {
    const trace = readTrace();
    const hit = () => {
      const audit = abilityAudit(trace, { hero: 'beastmaster', ability: 'primal_roar' });
      if ('error' in audit) throw new Error(audit.error);
      return audit.casts.find((c: any) => c.t === 2007.4)!;
    };
    expect(hit()).toMatchObject({ target_stunned_seconds: 3.8,
      stun_observation: { applied_at: 2007.4, logged_duration: 4, combined_from: 2006.9, combined_to: 2011.2, exclusive_seconds: null } });
    trace.controls[0].stunned = [[2006.9, 2011.2, 'unobserved_end']];
    expect(hit().target_stunned_seconds).toBeNull();
    delete trace.controls[0].stunned;
    expect(hit().target_stunned_seconds).toBeNull();
  });
});
