import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TRIAGE_REPORT_SCHEMA,
  buildTriageReport,
  formatTriageMarkdown,
  parseAgentArtifactName,
  refDomainOf,
} from '../../lib/triageReport.js';
import { parseTriageArgs, runTriageCli } from '../../scripts/triage-report.mjs';
import { FEEDBACK_SCHEMA, feedbackKey } from '../../lib/agent/feedback.js';
import { CHAT_LOG_SCHEMA } from '../../lib/chatLog.js';
import { SITE_FEEDBACK_SCHEMA } from '../../lib/siteFeedback.js';

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0); // 2026-12-01T12:00:00Z
const IN_WINDOW = '2026-11-30T10:00:00.000Z';
const OLD_OUTSIDE_7D = '2026-11-10T10:00:00.000Z';

describe('lib/triageReport: filename & ref domain parsers', () => {
  it('parses agent artifact filenames across optional lang/plan/ff/model/od/run suffixes and rejects non-artifacts', () => {
    expect(parseAgentArtifactName('9100904020.beastmaster.zh.p123.unverified.json')).toEqual({
      file: '9100904020.beastmaster.zh.p123.unverified.json',
      kind: 'unverified',
      match_id: 9100904020,
      hero: 'beastmaster',
      lang: 'zh',
      prompt_version: 123,
      plan: null,
      focus_fight: null,
      model: null,
      degraded: false,
      run: null,
    });
    expect(parseAgentArtifactName('agent/9100904020.phantom_assassin.en.p122.plan-push.ff-4.m-kimi-k3.1-pro.failed.json')).toEqual({
      file: '9100904020.phantom_assassin.en.p122.plan-push.ff-4.m-kimi-k3.1-pro.failed.json',
      kind: 'failed',
      match_id: 9100904020,
      hero: 'phantom_assassin',
      lang: 'en',
      prompt_version: 122,
      plan: 'push',
      focus_fight: 'fight:4',
      model: 'kimi-k3.1-pro',
      degraded: false,
      run: null,
    });
    // Degraded (OpenDota match-record-only) artifacts with default model (`.od` appended by degradedJobKeyOf)
    expect(parseAgentArtifactName('9100904020.axe.en.p124.od.failed.json')).toEqual({
      file: '9100904020.axe.en.p124.od.failed.json',
      kind: 'failed',
      match_id: 9100904020,
      hero: 'axe',
      lang: 'en',
      prompt_version: 124,
      plan: null,
      focus_fight: null,
      model: null,
      degraded: true,
      run: null,
    });
    expect(parseAgentArtifactName('9100904020.axe.en.p124.od.unverified.json')).toEqual({
      file: '9100904020.axe.en.p124.od.unverified.json',
      kind: 'unverified',
      match_id: 9100904020,
      hero: 'axe',
      lang: 'en',
      prompt_version: 124,
      plan: null,
      focus_fight: null,
      model: null,
      degraded: true,
      run: null,
    });
    // Degraded artifacts with explicit model: `.od` MUST be stripped before `.m-<model>` so model never absorbs `.od`
    expect(parseAgentArtifactName('9100904020.axe.en.p124.m-deepseek-chat.od.failed.json')).toEqual({
      file: '9100904020.axe.en.p124.m-deepseek-chat.od.failed.json',
      kind: 'failed',
      match_id: 9100904020,
      hero: 'axe',
      lang: 'en',
      prompt_version: 124,
      plan: null,
      focus_fight: null,
      model: 'deepseek-chat',
      degraded: true,
      run: null,
    });
    expect(parseAgentArtifactName('agent/9100904020.phantom_assassin.zh.p124.plan-push.m-kimi-k3.1-pro.od.unverified.json')).toEqual({
      file: '9100904020.phantom_assassin.zh.p124.plan-push.m-kimi-k3.1-pro.od.unverified.json',
      kind: 'unverified',
      match_id: 9100904020,
      hero: 'phantom_assassin',
      lang: 'zh',
      prompt_version: 124,
      plan: 'push',
      focus_fight: null,
      model: 'kimi-k3.1-pro',
      degraded: true,
      run: null,
    });
    expect(parseAgentArtifactName('9100904020.axe.en.p124.m-kimi-k3.1-pro.od.r2.review.json')).toMatchObject({
      kind: 'review',
      model: 'kimi-k3.1-pro',
      degraded: true,
      run: 2,
    });
    expect(parseAgentArtifactName('9100904020.axe.en.p124.m-kimi-k3.1-pro.r2.failed.json')).toMatchObject({
      kind: 'failed',
      model: 'kimi-k3.1-pro',
      degraded: false,
      run: 2,
    });
    expect(parseAgentArtifactName('9100904020.axe.p123.r2.review.json')).toMatchObject({
      kind: 'review',
      lang: null,
      prompt_version: 123,
      degraded: false,
      run: 2,
    });
    for (const bad of ['', null, '9100904020.trace.json.gz', 'notes.txt', 'random.json', '9100904020.axe.en.p124.od.od.failed.json']) {
      expect(parseAgentArtifactName(bad as any)).toBeNull();
    }
  });

  it('normalizes evidence refs into triage domains and returns null for invalid/empty refs', () => {
    expect(refDomainOf('death:axe:1')).toBe('death');
    expect(refDomainOf('deaths:axe:w20')).toBe('death');
    expect(refDomainOf('fight:4')).toBe('fight');
    expect(refDomainOf('fights:beastmaster:11')).toBe('fight');
    expect(refDomainOf('cast:beastmaster:primal_roar:7')).toBe('ability');
    expect(refDomainOf('immune:phantom_assassin:3:beastmaster-primal_roar')).toBe('ability');
    expect(refDomainOf('build:razor')).toBe('item');
    expect(refDomainOf('item_impact:axe')).toBe('item');
    expect(refDomainOf('lane:axe')).toBe('lane');
    expect(refDomainOf('window:axe:2')).toBe('economy_tempo');
    expect(refDomainOf('wards:disruptor:1')).toBe('ward');
    expect(refDomainOf('macro:razor:smoke:4')).toBe('macro');
    expect(refDomainOf('roshan:axe:1')).toBe('roshan');
    expect(refDomainOf('sieges:axe:1')).toBe('objective');
    expect(refDomainOf('draft:axe')).toBe('draft');
    expect(refDomainOf('custom_domain:foo')).toBe('custom_domain');
    for (const bad of ['', '   ', null, undefined, '123:bad']) {
      expect(refDomainOf(bad)).toBeNull();
    }
  });
});

describe('lib/triageReport: deterministic aggregation, filtering, and zero PII/messages leakage', () => {
  const secretOpening = 'SECRET_OPENING_PAYLOAD_DO_NOT_DUMP';
  const secretMessage = 'SECRET_TRANSCRIPT_MESSAGE_DO_NOT_DUMP';
  const secretContact = 'player.private@example.com';
  const secretKey = ['sk', 'triage', 'leak', '9876543210'].join('-');

  const sampleInputs = {
    unverified: [
      {
        file: '9100904020.beastmaster.zh.p123.unverified.json',
        data: {
          at: Date.parse(IN_WINDOW),
          status: 'ok',
          problems: [
            { where: 'finding', index: 0, kind: 'moment', text: '30:25' },
            { where: 'finding', index: 1, kind: 'number', text: '999' },
          ],
          dropped_findings: [{ title: 'Dropped 1' }],
        },
      },
      {
        file: '9100904021.axe.en.p122.unverified.json',
        data: {
          at: Date.parse(IN_WINDOW),
          status: 'unverified',
          problems: [{ where: 'verdict', index: 0, kind: 'sight', text: 'vision' }],
          dropped_findings: [],
        },
      },
      {
        file: '9100904022.lina.zh.p123.unverified.json',
        data: {
          at: Date.parse(OLD_OUTSIDE_7D),
          status: 'unverified',
          problems: [{ where: 'verdict', index: 0, kind: 'time', text: '10:00' }],
          dropped_findings: [],
        },
      },
    ],
    failed: [
      {
        file: '9100904030.razor.zh.p123.failed.json',
        data: {
          v: 1,
          hero: 'razor',
          lang: 'zh',
          model: 'deepseek-chat',
          opening: secretOpening,
          first: { messages: [{ role: 'user', content: secretMessage }], steps: 5 },
          run: { messages: [{ role: 'assistant', content: secretMessage }], steps: 7 },
          failed_at: Date.parse(IN_WINDOW),
          reason: 'output_cap',
          repair_rounds: 1,
          truncation_retries: 2,
          usage_source: 'provider_usage',
          detail: `Provider error with ${secretKey} ${'x'.repeat(250)}`,
        },
      },
    ],
    feedback: [
      // Single record citing TWO death refs and TWO fight refs: must count once per domain (death=1, fight=1)
      {
        schema: FEEDBACK_SCHEMA,
        at: IN_WINDOW,
        match_id: 9100904020,
        hero: 'beastmaster',
        lang: 'zh',
        prompt_version: 123,
        finding: { index: 0, of: 2, title: '死亡分析不对', refs: ['death:beastmaster:1', 'death:beastmaster:2', 'fight:4', 'fights:beastmaster:4'] },
        rating: 'wrong',
        reason: 'fact',
        comment: '实际被先手秒了',
        internal: false,
      },
      // Record with empty refs -> ref_domain = 'none'
      {
        schema: FEEDBACK_SCHEMA,
        at: IN_WINDOW,
        match_id: 9100904025,
        hero: 'axe',
        lang: 'en',
        prompt_version: 123,
        finding: { index: 0, of: 1, title: 'Too vague', refs: [] },
        rating: 'useless',
        reason: 'vague',
        comment: null,
        internal: false,
      },
      // Internal feedback (excluded by default)
      {
        schema: FEEDBACK_SCHEMA,
        at: IN_WINDOW,
        match_id: 9100904099,
        hero: 'lion',
        lang: 'en',
        prompt_version: 123,
        finding: { index: 0, of: 1, title: 'Internal QA', refs: ['death:lion:1'] },
        rating: 'wrong',
        reason: 'fact',
        internal: true,
      },
      // Old feedback outside 7 days
      {
        schema: FEEDBACK_SCHEMA,
        at: OLD_OUTSIDE_7D,
        match_id: 9100904000,
        hero: 'lina',
        lang: 'en',
        prompt_version: 120,
        finding: { index: 0, of: 1, title: 'Old feedback', refs: ['lane:lina'] },
        rating: 'wrong',
        reason: 'judgment',
        internal: false,
      },
    ],
    chatLogs: [
      {
        schema: CHAT_LOG_SCHEMA,
        id: 'c1',
        at: IN_WINDOW,
        surface: 'match_chat',
        match_id: 9100904020,
        hero: 'beastmaster',
        lang: 'zh',
        turn: 1,
        question: '这波为什么输了？',
        refs: ['fight:11'],
        status: 'ok',
        tools: ['fight_report'],
        tool_details: [{ name: 'fight_report', ok: false, had_gaps: false }],
        unverified_count: 1,
        unverified_kinds: ['number'],
        repair_rounds: 1,
        internal: false,
      },
      {
        schema: CHAT_LOG_SCHEMA,
        id: 'c2',
        at: IN_WINDOW,
        surface: 'patch_chat',
        match_id: null,
        hero: null,
        lang: 'en',
        turn: 1,
        question: 'Internal probe',
        refs: [],
        status: 'failed',
        tools: [],
        tool_details: null,
        unverified_count: 0,
        unverified_kinds: [],
        repair_rounds: null,
        internal: true,
      },
    ],
    siteFeedback: [
      {
        schema: SITE_FEEDBACK_SCHEMA,
        id: 'sf1',
        at: IN_WINDOW,
        category: 'bug',
        lang: 'zh',
        contact: secretContact,
        message: `页面报错，附 key=${secretKey}`,
      },
      {
        schema: SITE_FEEDBACK_SCHEMA,
        id: 'sf2',
        at: IN_WINDOW,
        category: 'suggestion',
        lang: 'en',
        contact: null,
        message: 'Add lane comparison chart',
      },
    ],
  };

  it('enforces zero leakage of failed messages/opening and site-feedback contact PII in JSON and Markdown', () => {
    const report = buildTriageReport(sampleInputs, { days: 7, now: NOW });
    const md = formatTriageMarkdown(report);
    const jsonStr = JSON.stringify(report);

    expect(report.schema).toBe(TRIAGE_REPORT_SCHEMA);
    // Strict zero leakage of messages, opening, contact PII, and raw API keys
    for (const forbidden of [secretOpening, secretMessage, secretContact, secretKey]) {
      expect(jsonStr).not.toContain(forbidden);
      expect(md).not.toContain(forbidden);
    }
    expect(report.failed.items).toHaveLength(1);
    expect(report.failed.items[0]).not.toHaveProperty('messages');
    expect(report.failed.items[0]).not.toHaveProperty('opening');
    expect(report.failed.items[0]).not.toHaveProperty('first');
    expect(report.failed.items[0]).not.toHaveProperty('run');
    expect(report.failed.items[0].detail!.length).toBeLessThanOrEqual(200);
    expect(report.failed.items[0].detail).toContain('[REDACTED]');
    // Repair-stage checkpoint without top-level `steps` sums investigation (first.steps=5) + repair (run.steps=7) = 12.
    expect(report.failed.items[0].steps).toBe(12);

    // Site feedback keeps ONLY has_contact boolean, never contact value
    expect(report.site_feedback.total).toBe(2);
    expect(report.site_feedback.with_contact).toBe(1);
    for (const item of report.site_feedback.items) {
      expect(item).not.toHaveProperty('contact');
    }
    expect(report.site_feedback.items.find((x: any) => x.id === 'sf1')?.has_contact).toBe(true);
    expect(report.site_feedback.items.find((x: any) => x.id === 'sf2')?.has_contact).toBe(false);
    expect(md).toContain('[has_contact]');

    // Per-record ref_domain deduplication in negative feedback clusters
    expect(report.feedback.internal_excluded).toBe(1);
    expect(report.feedback.outside_window).toBe(1);
    expect(report.feedback.negative_clusters).toEqual([
      expect.objectContaining({ prompt_version: 123, tag: 'useless:vague', ref_domain: 'none', count: 1 }),
      expect.objectContaining({ prompt_version: 123, tag: 'wrong:fact', ref_domain: 'death', count: 1 }),
      expect.objectContaining({ prompt_version: 123, tag: 'wrong:fact', ref_domain: 'fight', count: 1 }),
    ]);

    // Chat issues and tool errors
    expect(report.chat.total).toBe(1);
    expect(report.chat.internal_excluded).toBe(1);
    expect(report.chat.unverified_turns).toBe(1);
    expect(report.chat.tool_errors).toEqual({ fight_report: 1 });
    expect(report.chat.issues).toHaveLength(1);

    // Unverified windowing
    expect(report.unverified.total).toBe(2);
    expect(report.unverified.outside_window).toBe(1);
    expect(report.unverified.dropped_findings_total).toBe(1);
  });

  it('supports days=0 (all time), promptVersion filtering, and includeInternal=true', () => {
    const allTime = buildTriageReport(sampleInputs, { days: 0, includeInternal: true, now: NOW });
    expect(allTime.window.since).toBeNull();
    expect(allTime.unverified.total).toBe(3);
    expect(allTime.feedback.all.n).toBe(4);
    expect(allTime.feedback.internal_excluded).toBe(0);
    expect(allTime.chat.total).toBe(2);
    expect(allTime.chat.non_ok_turns).toBe(1);

    const p123Only = buildTriageReport(sampleInputs, { days: 0, promptVersion: 123, now: NOW });
    expect(p123Only.unverified.total).toBe(2);
    expect(p123Only.unverified.filtered_prompt_version).toBe(1);
    expect(p123Only.failed.total).toBe(1);
    expect(p123Only.feedback.all.n).toBe(2);
    expect(p123Only.feedback.filtered_prompt_version).toBe(1);
    // Chat & site feedback carry no prompt_version and remain intact
    expect(p123Only.chat.total).toBe(1);
    expect(p123Only.site_feedback.total).toBe(2);
  });

  it('sums first.steps + run.steps on repair-stage failed checkpoints without top-level steps and renders unknown chat tool errors', () => {
    const report = buildTriageReport({
      failed: [
        {
          file: '9100904041.axe.en.p124.failed.json',
          data: {
            failed_at: Date.parse('2026-11-30T10:03:00.000Z'),
            reason: 'output_cap',
            first: { steps: 5 },
            run: { steps: 3 },
          },
        },
        {
          file: '9100904042.axe.en.p124.failed.json',
          data: {
            failed_at: Date.parse('2026-11-30T10:02:00.000Z'),
            reason: 'timeout',
            first: null,
            run: { steps: 4 },
          },
        },
        {
          file: '9100904043.axe.en.p124.failed.json',
          data: {
            failed_at: Date.parse('2026-11-30T10:01:00.000Z'),
            reason: 'provider_error',
            steps: 9,
            first: { steps: 5 },
            run: { steps: 3 },
          },
        },
        {
          file: '9100904044.axe.en.p124.failed.json',
          data: {
            failed_at: Date.parse('2026-11-30T10:00:00.000Z'),
            reason: 'unknown_err',
          },
        },
      ],
      chatLogs: [
        {
          schema: CHAT_LOG_SCHEMA,
          id: 'legacy-chat-1',
          at: IN_WINDOW,
          surface: 'match_chat',
          match_id: 9100904041,
          hero: 'axe',
          lang: 'en',
          turn: 1,
          question: 'Legacy log without tool_details?',
          status: 'ok',
          tools: ['lane_report'],
          unverified_count: 0,
          internal: false,
        },
      ],
    }, { days: 7, now: NOW });

    expect(report.failed.items.map((x: any) => ({ file: x.file, steps: x.steps }))).toEqual([
      { file: '9100904041.axe.en.p124.failed.json', steps: 8 },
      { file: '9100904042.axe.en.p124.failed.json', steps: 4 },
      { file: '9100904043.axe.en.p124.failed.json', steps: 9 },
      { file: '9100904044.axe.en.p124.failed.json', steps: null },
    ]);
    expect(report.chat.tool_errors).toBeNull();
    const md = formatTriageMarkdown(report);
    expect(md).toContain('Tool errors: unknown');
    expect(md).not.toContain('Tool errors: none');
  });
});

describe('scripts/triage-report.mjs CLI (GCS mirror & AGENT_REVIEW_DIR layouts)', () => {
  it('parses valid and rejects malformed CLI flags', () => {
    expect(parseTriageArgs(['./mirror'])).toMatchObject({
      dir: './mirror',
      days: 7,
      promptVersion: null,
      includeInternal: false,
      markdown: false,
      json: false,
      out: null,
      jsonOut: null,
    });
    expect(parseTriageArgs(['./mirror', '--days', '0', '--prompt-version', '123', '--include-internal', '--json', '--out', 'a.md', '--json-out', 'a.json'])).toMatchObject({
      dir: './mirror',
      days: 0,
      promptVersion: 123,
      includeInternal: true,
      json: true,
      out: 'a.md',
      jsonOut: 'a.json',
    });
    for (const bad of [[], ['a', 'b'], ['dir', '--days', '-1'], ['dir', '--days', 'abc'], ['dir', '--prompt-version', '0'], ['dir', '--unknown'], ['dir', '--out']]) {
      expect(parseTriageArgs(bad)).toBeNull();
    }
  });

  it('reads GCS mirror layout and AGENT_REVIEW_DIR layout, handles extensionless feedback files, and writes --out / --json-out', async () => {
    const root = mkdtempSync(join(tmpdir(), 'triage-cli-'));
    try {
      // 1) GCS mirror layout: <gcs>/agent/, <gcs>/agent/feedback/, <gcs>/chat-logs/, <gcs>/site-feedback/
      const gcs = join(root, 'gcs-mirror');
      mkdirSync(join(gcs, 'agent', 'feedback'), { recursive: true });
      mkdirSync(join(gcs, 'chat-logs'), { recursive: true });
      mkdirSync(join(gcs, 'site-feedback'), { recursive: true });

      writeFileSync(join(gcs, 'agent', '9100904020.axe.zh.p123.failed.json'), JSON.stringify({
        failed_at: Date.parse(IN_WINDOW),
        reason: 'timeout',
        opening: 'TOP_SECRET_OPENING',
        run: { messages: [{ role: 'user', content: 'TOP_SECRET_MSG' }], steps: 3 },
        detail: 'timed out waiting',
      }));
      // Extensionless feedbackKey file
      writeFileSync(join(gcs, 'agent', 'feedback', feedbackKey('9100904020.axe.zh.p123', { finding: 0, id: 'abcdefghij12' })), JSON.stringify({
        schema: FEEDBACK_SCHEMA,
        at: IN_WINDOW,
        match_id: 9100904020,
        hero: 'axe',
        lang: 'zh',
        prompt_version: 123,
        finding: { index: 0, of: 1, title: '误判出装', refs: ['build:axe', 'item:axe:bkb'] },
        rating: 'wrong',
        reason: 'fact',
        internal: false,
      }));
      writeFileSync(join(gcs, 'chat-logs', '2026-11-30.chat1.json'), JSON.stringify({
        schema: CHAT_LOG_SCHEMA,
        id: 'chat1',
        at: IN_WINDOW,
        surface: 'match_chat',
        match_id: 9100904020,
        hero: 'axe',
        lang: 'zh',
        turn: 1,
        question: '为什么没赢？',
        status: 'no_answer',
        tools: [],
        tool_details: [],
        unverified_count: 0,
        unverified_kinds: [],
        repair_rounds: 0,
        internal: false,
      }));
      writeFileSync(join(gcs, 'site-feedback', 'sf-01.json'), JSON.stringify({
        schema: SITE_FEEDBACK_SCHEMA,
        id: 'sf-01',
        at: IN_WINDOW,
        category: 'bug',
        lang: 'en',
        contact: 'secret.user@proton.me',
        message: 'Chart did not load',
      }));

      const mdOut = join(root, 'out', 'triage.md');
      const jsonOut = join(root, 'out', 'triage.json');
      let stdoutText = '';
      const res = await runTriageCli(
        [gcs, '--days', '7', '--json', '--out', mdOut, '--json-out', jsonOut],
        { stdout: (s) => { stdoutText += s; }, stderr: () => {}, now: NOW },
      );
      expect(res.code).toBe(0);
      const writtenJson = readFileSync(jsonOut, 'utf8');
      const writtenMd = readFileSync(mdOut, 'utf8');
      expect(stdoutText).toBe(writtenJson);
      expect(writtenJson).not.toContain('TOP_SECRET_OPENING');
      expect(writtenJson).not.toContain('TOP_SECRET_MSG');
      expect(writtenJson).not.toContain('secret.user@proton.me');
      expect(writtenMd).not.toContain('secret.user@proton.me');
      const parsed = JSON.parse(writtenJson);
      expect(parsed.counts).toMatchObject({ failed: 1, feedback: 1, chat_turns: 1, chat_issues: 1, site_feedback: 1 });
      // Both build:axe and item:axe:bkb map to 'item' -> deduplicated to count 1
      expect(parsed.feedback.negative_clusters).toEqual([
        expect.objectContaining({ prompt_version: 123, tag: 'wrong:fact', ref_domain: 'item', count: 1 }),
      ]);

      // 2) AGENT_REVIEW_DIR local layout: <dir>/*.unverified.json, <dir>/feedback/, <dir>/chat-logs/, <dir>/site-feedback/
      const localDir = join(root, 'agent-review-dir');
      mkdirSync(join(localDir, 'feedback'), { recursive: true });
      writeFileSync(join(localDir, '9100904020.axe.en.p123.unverified.json'), JSON.stringify({
        at: Date.parse(IN_WINDOW),
        status: 'unverified',
        problems: [{ where: 'verdict', index: 0, kind: 'time', text: '12:34' }],
        dropped_findings: [],
      }));
      writeFileSync(join(localDir, 'feedback', 'fb1.json'), JSON.stringify({
        schema: FEEDBACK_SCHEMA,
        at: IN_WINDOW,
        match_id: 9100904020,
        hero: 'axe',
        lang: 'en',
        prompt_version: 123,
        finding: { index: 0, of: 1, title: 'Wrong timing', refs: ['lane:axe'] },
        rating: 'wrong',
        reason: 'fact',
      }));
      let mdStdout = '';
      const localRes = await runTriageCli(
        [localDir, '--markdown'],
        { stdout: (s) => { mdStdout += s; }, stderr: () => {}, now: NOW },
      );
      expect(localRes.code).toBe(0);
      expect(localRes.report!.counts).toMatchObject({ unverified: 1, feedback: 1, failed: 0, chat_turns: 0, site_feedback: 0 });
      expect(mdStdout).toContain('# Offline Triage Report');
      expect(mdStdout).toContain('`wrong:fact`');

      // 3) Error codes: invalid args -> 2, missing dir -> 3
      const badArgs = await runTriageCli([], { stdout: () => {}, stderr: () => {} });
      expect(badArgs.code).toBe(2);
      const missingDir = await runTriageCli([join(root, 'does-not-exist')], { stdout: () => {}, stderr: () => {} });
      expect(missingDir.code).toBe(3);

      // 4) Degraded (.od) artifacts via readAgentArtifactsFromDir (default model & explicit model)
      const degradedDir = join(root, 'degraded-mirror');
      mkdirSync(join(degradedDir, 'agent'), { recursive: true });
      writeFileSync(join(degradedDir, 'agent', '9100904020.axe.en.p124.od.failed.json'), JSON.stringify({
        failed_at: Date.parse('2026-11-30T11:00:00.000Z'),
        reason: 'timeout',
        run: { steps: 3 },
      }));
      writeFileSync(join(degradedDir, 'agent', '9100904021.lina.zh.p124.m-kimi-k3.1-pro.od.failed.json'), JSON.stringify({
        failed_at: Date.parse('2026-11-30T10:30:00.000Z'),
        reason: 'output_cap',
        first: { steps: 4 },
        run: { steps: 2 },
      }));
      writeFileSync(join(degradedDir, 'agent', '9100904020.axe.en.p124.od.unverified.json'), JSON.stringify({
        at: Date.parse('2026-11-30T11:05:00.000Z'),
        status: 'ok',
        problems: [{ where: 'finding', index: 0, kind: 'number', text: '999' }],
        dropped_findings: [],
      }));
      let odMd = '';
      const odRes = await runTriageCli(
        [degradedDir, '--days', '7', '--markdown'],
        { stdout: (s) => { odMd += s; }, stderr: () => {}, now: NOW },
      );
      expect(odRes.code).toBe(0);
      expect(odRes.report!.counts).toMatchObject({ failed: 2, unverified: 1 });
      expect(odRes.report!.failed.by_model).toEqual({ 'kimi-k3.1-pro': 1, unknown: 1 });
      expect(odRes.report!.failed.items).toEqual([
        expect.objectContaining({ file: '9100904020.axe.en.p124.od.failed.json', model: null, degraded: true, steps: 3 }),
        expect.objectContaining({ file: '9100904021.lina.zh.p124.m-kimi-k3.1-pro.od.failed.json', model: 'kimi-k3.1-pro', degraded: true, steps: 6 }),
      ]);
      expect(odRes.report!.unverified.items).toEqual([
        expect.objectContaining({ file: '9100904020.axe.en.p124.od.unverified.json', model: null, degraded: true, problem_count: 1 }),
      ]);
      expect(odMd).toContain('`9100904020` axe [od]');
      expect(odMd).toContain('`9100904021` lina [od]');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
