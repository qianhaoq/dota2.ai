import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sanitizeAnalyticsProps, validateAnalyticsEvent } from '../../lib/analyticsEvents.js';
import { summarizeFunnel } from '../../lib/analyticsFunnel.js';
import {
  FEEDBACK_SCHEMA,
  formatFeedbackAuditMarkdown,
  summarizeFeedback,
} from '../../lib/agent/feedback.js';

const ev = (event: string, anonId: string | null, props: Record<string, unknown> = {}, ts = '2026-11-24T01:00:00Z', extra: Record<string, unknown> = {}) => ({
  type: 'analytics',
  event,
  props,
  anonId,
  ts,
  ...extra,
});

describe('PR-19 (#363): Phase 2 telemetry allowlist, funnel loop, and wrong:fact weekly audit', () => {
  it('enforces scalar/identifier-only props on all 4 Phase 2 events and strips PII/free text', () => {
    expect(validateAnalyticsEvent({
      event: 'focus_pinned',
      props: { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', domain: 'laning_trading', title: 'Do not keep free text', cue: 'foo' },
      anonId: 'anon_123e4567-e89b-42d3-a456-426614174000',
    })).toEqual({
      ok: true,
      event: 'focus_pinned',
      props: { matchId: '9100904020', lang: 'zh', hero: 'beastmaster', domain: 'laning_trading' },
      anonId: 'anon_123e4567-e89b-42d3-a456-426614174000',
    });

    // Rejects unknown domain, unknown verdict, unknown recall kind, unknown plan
    expect(sanitizeAnalyticsProps({ domain: 'arbitrary_domain', hero: 'axe' }, 'focus_pinned')).toEqual({ hero: 'axe' });
    expect(sanitizeAnalyticsProps({ domain: 'post_fight_objectives', verdict: 'amazing' }, 'focus_checked')).toEqual({ domain: 'post_fight_objectives' });
    expect(sanitizeAnalyticsProps({ kind: 'custom', plan: 'cheese_strat' }, 'active_recall_picked')).toEqual({});
    expect(sanitizeAnalyticsProps({ kind: 'fight', matchId: '9100904020', fight: 'fight:3' }, 'active_recall_picked')).toEqual({ kind: 'fight', matchId: '9100904020' });
    expect(sanitizeAnalyticsProps({ matchId: '9100904020', hero: 'dark_willow', lang: 'en', email: 'a@b.c' }, 'pro_items_opened')).toEqual({ matchId: '9100904020', hero: 'dark_willow', lang: 'en' });
  });

  it('tracks Phase 2 funnel steps, 7-day Focus Card check loop, verdicts, and excludes internal browsers whole', () => {
    const entries = [
      // Visitor A: opened -> Active Recall (plan + fight) -> pro_items -> pinned Focus Card -> checked within 3 days
      ev('match_opened', 'anon_a', { matchId: '1' }, '2026-11-01T10:00:00Z'),
      ev('active_recall_picked', 'anon_a', { kind: 'plan', plan: 'push' }, '2026-11-01T10:01:00Z'),
      ev('active_recall_picked', 'anon_a', { kind: 'fight' }, '2026-11-01T10:02:00Z'),
      ev('pro_items_opened', 'anon_a', { hero: 'axe' }, '2026-11-01T10:05:00Z'),
      ev('focus_pinned', 'anon_a', { domain: 'fight_positioning_and_spells' }, '2026-11-01T10:06:00Z'),
      ev('focus_checked', 'anon_a', { domain: 'fight_positioning_and_spells', verdict: 'practiced' }, '2026-11-04T10:06:00Z'),

      // Visitor B: pinned on Nov 1, checked on Nov 10 (> 7 days -> not_checked in 7d window, verdict still counted)
      ev('match_opened', 'anon_b', { matchId: '2' }, '2026-11-01T12:00:00Z'),
      ev('focus_pinned', 'anon_b', { domain: 'item_timing_and_answer' }, '2026-11-01T12:05:00Z'),
      ev('focus_checked', 'anon_b', { domain: 'item_timing_and_answer', verdict: 'needs_work' }, '2026-11-10T12:05:00Z'),

      // Visitor C: pinned on Nov 18 (window ends Nov 20 -> pending <7d)
      ev('match_opened', 'anon_c', { matchId: '3' }, '2026-11-18T12:00:00Z'),
      ev('active_recall_picked', 'anon_c', { kind: 'plan', plan: 'late' }, '2026-11-18T12:01:00Z'),
      ev('focus_pinned', 'anon_c', { domain: 'laning_trading' }, '2026-11-18T12:05:00Z'),

      // Visitor D: checked BEFORE pinning -> not_checked (window ends Nov 20 > 7d)
      ev('focus_checked', 'anon_d', { domain: 'warding_and_smokes', verdict: 'not_triggered' }, '2026-11-01T08:00:00Z'),
      ev('focus_pinned', 'anon_d', { domain: 'warding_and_smokes' }, '2026-11-01T09:00:00Z'),

      // Anchor end of window at Nov 20
      ev('match_opened', 'anon_e', { matchId: '4' }, '2026-11-20T12:00:00Z'),

      // Internal browser: marked internal on ONE event -> ALL of its Phase 2 events excluded!
      ev('match_opened', 'anon_internal', { matchId: '5' }, '2026-11-01T10:00:00Z'),
      ev('focus_pinned', 'anon_internal', { domain: 'laning_trading' }, '2026-11-01T10:05:00Z'),
      ev('focus_checked', 'anon_internal', { domain: 'laning_trading', verdict: 'practiced' }, '2026-11-02T10:05:00Z', { internal: true }),
    ];

    const out = summarizeFunnel(entries);
    expect(out.internal).toEqual({ events: 3, browsers: 1 });
    expect(out.browsers).toMatchObject({
      opened: 4,
      activeRecall: 2,
      proItems: 1,
      focusPinned: 4,
      focusChecked: 3,
    });
    expect(out.ofOpened).toMatchObject({
      activeRecall: 2,
      proItems: 1,
      focusPinned: 3,
      focusChecked: 2,
    });
    expect(out.activeRecallByKind).toEqual({ plan: 2, fight: 1 });
    expect(out.focusLoop).toEqual({
      pinned: 4,
      checked_within_7_days: 1,
      pending: 1,
      not_checked: 2,
    });
    expect(out.focusVerdicts).toEqual({ practiced: 1, needs_work: 1, not_triggered: 1 });

    // CLI scripts/funnel.mjs renders Phase 2 lines cleanly
    const cliOut = execFileSync(process.execPath, ['scripts/funnel.mjs'], {
      input: `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`,
      encoding: 'utf8',
    });
    expect(cliOut).toContain('pinned a next-game Focus Card');
    expect(cliOut).toContain('focus card loop (Phase 2): 4 browser(s) pinned a Focus Card — checked within 7 days: 1; pending (<7d): 1; not checked: 2');
    expect(cliOut).toContain('focus check verdicts (events): practiced 1, needs_work 1, not_triggered 1');
    expect(cliOut).toContain('active recall breakdown (browsers): plan 2, fight 1');
  });

  it('groups wrong:fact feedback by (prompt_version, finding.title, refs) and renders issue-ready Markdown via CLI', () => {
    const mk = (over: Record<string, unknown> = {}) => ({
      schema: FEEDBACK_SCHEMA,
      at: '2026-11-28T10:00:00.000Z',
      match_id: 9100904020,
      hero: 'beastmaster',
      lang: 'zh',
      prompt_version: 98,
      plan: null,
      model: 'deepseek-chat',
      finding: { index: 0, of: 3, title: '误判黑皇杖时机 | 测试', refs: ['build:beastmaster', 'fight:4'] },
      rating: 'wrong',
      reason: 'fact',
      ...over,
    });

    const records = [
      mk({ at: '2026-11-27T09:00:00.000Z', match_id: 9100904020, finding: { index: 0, of: 3, title: '误判黑皇杖时机 | 测试', refs: ['fight:4', 'build:beastmaster'] } }),
      mk({ at: '2026-11-28T11:00:00.000Z', match_id: 9100904099, lang: 'en', finding: { index: 1, of: 3, title: '误判黑皇杖时机 | 测试', refs: ['build:beastmaster', 'fight:4', 'build:beastmaster'] } }),
      // Different prompt version stays in a separate audit cluster
      mk({ at: '2026-11-28T12:00:00.000Z', prompt_version: 97, match_id: 9100904055 }),
      // wrong:judgment and right are NOT included in wrong_fact_audit
      mk({ rating: 'wrong', reason: 'judgment', match_id: 9100904011 }),
      mk({ rating: 'right', reason: null, match_id: 9100904012 }),
    ];

    const summary = summarizeFeedback(records);
    expect(summary.wrong_fact_audit).toHaveLength(2);
    expect(summary.wrong_fact_audit[0]).toEqual({
      prompt_version: 98,
      title: '误判黑皇杖时机 | 测试',
      refs: ['build:beastmaster', 'fight:4'],
      count: 2,
      first_at: '2026-11-27T09:00:00.000Z',
      latest_at: '2026-11-28T11:00:00.000Z',
      heroes: ['beastmaster'],
      langs: ['en', 'zh'],
      models: ['deepseek-chat'],
      match_ids: [9100904020, 9100904099],
    });
    expect(summary.wrong_fact_audit[1].prompt_version).toBe(97);
    expect(summary.wrong_fact_audit[1].count).toBe(1);

    // Pipe characters in finding titles are escaped so Markdown table stays valid
    const md = formatFeedbackAuditMarkdown(summary, { files: 5, unreadable: 0 });
    expect(md).toContain('# Weekly Reader Feedback & `wrong:fact` Audit');
    expect(md).toContain('| 2 | p98 | 误判黑皇杖时机 \\| 测试 | `build:beastmaster`, `fight:4` |');

    // End-to-end CLI test for scripts/feedback-report.mjs --markdown and --markdown-out
    const dir = mkdtempSync(join(tmpdir(), 'fb-audit-'));
    try {
      const fbDir = join(dir, 'fb');
      const mdOut = join(dir, 'audit.md');
      const jsonOut = join(dir, 'audit.json');
      mkdirSync(fbDir, { recursive: true });
      records.forEach((r, idx) => writeFileSync(join(fbDir, `r${idx}.json`), JSON.stringify(r)));

      const stdoutMd = execFileSync(
        process.execPath,
        ['scripts/feedback-report.mjs', fbDir, '--markdown', '--markdown-out', mdOut, '--json', jsonOut],
        { encoding: 'utf8' },
      );
      expect(stdoutMd).toContain('## `wrong:fact` Audit (Grouped by Prompt Version, Finding & Refs)');
      expect(stdoutMd).toContain('| 2 | p98 | 误判黑皇杖时机 \\| 测试 |');
      expect(stdoutMd).not.toContain('internal excluded');
      expect(readFileSync(mdOut, 'utf8')).toBe(stdoutMd);
      const parsedJson = JSON.parse(readFileSync(jsonOut, 'utf8'));
      expect(parsedJson.wrong_fact_audit).toHaveLength(2);
      expect(parsedJson.internal_excluded).toBe(0);

      // Add an internal record: excluded by default, included with --include-internal
      writeFileSync(join(fbDir, 'r_internal.json'), JSON.stringify(mk({ internal: true, match_id: 9100904999 })));
      const stdoutDefault = execFileSync(process.execPath, ['scripts/feedback-report.mjs', fbDir], { encoding: 'utf8' });
      expect(stdoutDefault).toContain('1 internal excluded');
      const stdoutWithInternal = execFileSync(process.execPath, ['scripts/feedback-report.mjs', fbDir, '--include-internal'], { encoding: 'utf8' });
      expect(stdoutWithInternal).toContain('0 internal excluded');
      expect(stdoutWithInternal).toContain('6 word(s) on findings');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
