import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { createBalanceMonitor } from '../../lib/agent/modelBalance.js';

/**
 * The email alerts in infra/alerts/ (docs/ALERTS.md) each match one log line by its words. Nothing else ties a
 * policy to the code that writes the line: reword the line and the alert goes quiet without a failing check —
 * the kind of silence the alerts are there to end (#630, #748). These tests hold the two together.
 */
const DIR = new URL('../../infra/alerts/', import.meta.url);
const policies = Object.fromEntries(readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(new URL(f, DIR), 'utf8'))]));
const filterOf = (name: string): string => policies[name].conditions[0].conditionMatchedLog.filter;

/**
 * Whether a log line's text satisfies a filter's `textPayload` terms: the part of the Logging query language
 * the policies use (AND, OR, NOT, parentheses, `textPayload:"words"`, matched without regard to case). Terms on
 * other fields (the service, the log's name, the severity) say which log is read, not which line, and count as met.
 */
function textMatches(filter: string, line: string): boolean {
  const tokens = filter.match(/\(|\)|\bAND\b|\bOR\b|\bNOT\b|[\w.]+\s*(?::|>=|=)\s*(?:"(?:[^"\\]|\\.)*"|[\w.%-]+)/g) ?? [];
  let i = 0;
  const term = (): boolean => {
    const t = tokens[i++];
    if (t === 'NOT') return !term();
    if (t === '(') { const v = or(); i += 1; return v; }
    const m = /^textPayload\s*:\s*"((?:[^"\\]|\\.)*)"$/.exec(t);
    return m ? line.toLowerCase().includes(m[1].replace(/\\(.)/g, '$1').toLowerCase()) : true;
  };
  const and = (): boolean => { let v = term(); while (tokens[i] === 'AND') { i += 1; const r = term(); v = v && r; } return v; };
  const or = (): boolean => { let v = and(); while (tokens[i] === 'OR') { i += 1; const r = and(); v = v || r; } return v; };
  const v = or();
  if (i !== tokens.length) throw new Error(`filter not read to its end: ${filter}`);
  return v;
}

describe('alert policies (infra/alerts)', () => {
  it('are log-match policies with a rate limit and a note on what to do, and carry no channel', () => {
    expect(Object.keys(policies).sort()).toEqual(['build-failed', 'deploy-not-ready', 'model-balance', 'model-out-of-credit']);
    for (const [name, p] of Object.entries<any>(policies)) {
      expect(p.displayName, name).toMatch(/^dota2\.ai: /);
      expect(p.conditions, name).toHaveLength(1);
      expect(typeof p.conditions[0].conditionMatchedLog.filter, name).toBe('string');
      // A log-match policy without a rate limit is refused by the API; with one, an outage mails at this pace.
      expect(p.alertStrategy.notificationRateLimit.period, name).toMatch(/^\d+s$/);
      expect(p.documentation.content.length, name).toBeGreaterThan(80);
      // The channel is the owner's mailbox: its id is given when the policy is created, never committed.
      expect(p.notificationChannels, name).toBeUndefined();
      expect(JSON.stringify(p), name).not.toMatch(/notificationChannels\/\d/);
    }
  });

  it('the filter reader follows AND, OR, NOT and parentheses', () => {
    const f = 'resource.type="x" AND (textPayload:"a b" OR textPayload:"c") AND NOT textPayload:"d"';
    expect(textMatches(f, 'has A B in it')).toBe(true);
    expect(textMatches(f, 'has c')).toBe(true);
    expect(textMatches(f, 'has c and d')).toBe(false);
    expect(textMatches(f, 'has neither')).toBe(false);
  });

  it('model-balance: fires on the lines the balance monitor writes when the account is low or empty, not when it is restored', async () => {
    const logs: string[] = [];
    const answers = [
      { known: true as const, available: true, total: 14.5, currency: 'CNY' },
      { known: true as const, available: false, total: -0.24, currency: 'CNY' },
      { known: true as const, available: true, total: 80, currency: 'CNY' },
    ];
    const monitor = createBalanceMonitor({
      models: [{ id: 'deepseek-flash', provider: 'deepseek', apiKey: 'sk-test' }],
      readBalanceFn: (async () => answers.shift()!) as any,
      now: () => 1_000_000,
      // server.js writes the monitor's lines this way.
      log: (m: string) => logs.push(`WARNING: [agent] ${m}`),
    });
    await monitor.check(); await monitor.check(); await monitor.check();
    expect(logs).toHaveLength(3);
    const f = filterOf('model-balance');
    expect(logs.map((l) => textMatches(f, l))).toEqual([true, true, false]);
    expect(logs[2]).toContain('model balance restored');
  });

  it('model-out-of-credit: fires when a request ends for lack of credit, not when another provider goes on to answer it', () => {
    const f = filterOf('model-out-of-credit');
    // Lines as production wrote them on 2026-12-16, when both accounts were empty.
    const refused = [
      '[agent] deep-review error match=9144226797 hero=furion model=deepseek-flash: reason=model_out_of_credit status=402 (APIError)',
      '[agent] team-audit error match=9146728726 side=radiant tone=spicy: reason=model_out_of_credit status=402',
      '[agent] player-coach error mode=diagnosis scope=ranked: reason=model_out_of_credit status=402',
    ];
    const notRefused = [
      // The first provider is out of credit and the next one answers: the reader is served.
      'WARNING: [agent] model provider gemini rests 21600s (first call): reason=model_out_of_credit status=402',
      'WARNING: [agent] model provider deepseek asked instead of gemini',
      '[agent] deep-review fallback match=1 hero=axe: reason=model_out_of_credit; restarting clean on fallback provider',
      '[agent] chat fallback match=1 hero=axe: reason=model_out_of_credit; retrying on fallback provider',
      '[agent] team-audit fallback match=1 side=dire: reason=model_out_of_credit; retrying on fallback provider',
      '[agent] player-coach fallback mode=diagnosis scope=ranked: reason=model_out_of_credit; retrying on fallback provider',
      // A reader's own key, and failures for other reasons.
      '[agent] byok chat failed match=9100904020: byok_insufficient_balance',
      '[agent] deep-review error match=1 hero=axe model=deepseek-flash: reason=timeout (Error)',
      '[agent] player-coach mode=diagnosis scope=ranked games=28 cached=4 -> unavailable reason=model_out_of_credit ms=5052',
    ];
    expect(refused.map((l) => textMatches(f, l))).toEqual(refused.map(() => true));
    expect(notRefused.map((l) => textMatches(f, l))).toEqual(notRefused.map(() => false));
  });

  it('model-out-of-credit: the code still writes the lines the filter reads', () => {
    // The lines are written inline where each request ends; their wording is what the filter matches.
    const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
    const ending = 'reason=${why.reason}${why.status != null ? ` status=${why.status}` : \'\'}';
    expect(src('lib/agent/service/reviewRunner.js')).toContain('log(`deep-review error match=${matchId} hero=${key}${tag}: ' + ending);
    expect(src('lib/agent/service.js')).toContain('log(`team-audit error match=${matchId} side=${resolved.side} tone=${normTone}: ' + ending);
    expect(src('lib/agent/service.js')).toContain('log(`player-coach error mode=${mode} scope=${scope}: ' + ending);
    // A request a second provider takes over says "fallback", never "error": the filter tells the two apart by that word.
    for (const p of ['lib/agent/service.js', 'lib/agent/service/reviewRunner.js', 'lib/agent/advisorHttp.js']) {
      for (const line of src(p).split('\n').filter((l) => l.includes('fallback provider'))) expect(line, p).not.toMatch(/ error /);
    }
    expect(src('lib/agent/modelFailure.js')).toContain("'model_out_of_credit'");
  });

  it('deploy-not-ready and build-failed: fire on what a failed deploy left in the log on 2026-12-01', () => {
    // Cloud Run's system event and Cloud Build's step line, as logged during #630.
    expect(filterOf('deploy-not-ready')).toContain('protoPayload.status.message:"Ready condition status changed to False"');
    expect(filterOf('deploy-not-ready')).toContain('resource.labels.service_name="dota2-ai"');
    expect(filterOf('deploy-not-ready')).toContain('severity>=ERROR');
    expect(textMatches(filterOf('build-failed'), 'ERROR: build step 2 "gcr.io/google.com/cloudsdktool/cloud-sdk:slim" failed: step exited with non-zero status: 1')).toBe(true);
    expect(textMatches(filterOf('build-failed'), 'Step #2 - "Deploy": Deploying container to Cloud Run service')).toBe(false);
  });
});
