import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { openAiCompatible } from '../../lib/agent/loop.js';
import { openAiResponses } from '../../lib/agent/openaiResponses.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';
import { runDeepReview } from '../../lib/agent/deepReview.js';
import { parseChatBody, runChat } from '../../lib/agent/chat.js';
import { createAgentService } from '../../lib/agent/service.js';
import { parseFeedbackPostBody, parseReviewPostBody, parseReviewQuery } from '../../lib/agent/httpContract.js';
import { DSH_TOOL_DOCS } from '../../packages/dsh/src/tools.js';
import { SKILL, parseSkillFrontmatter, skillRegistration } from '../../packages/dsh/src/skill.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));

describe('PR-A3: stream iterator cleanup on every exceptional exit (PR-A2 deferred P2)', () => {
  it('openAiCompatible calls iter.return() when onDelta throws and does not call it on normal completion', async () => {
    const iterReturnErr = vi.fn(async () => ({ done: true, value: undefined }));
    const errClient = {
      chat: {
        completions: {
          create: async () => ({
            [Symbol.asyncIterator]() {
              let sent = false;
              return {
                async next() {
                  if (!sent) {
                    sent = true;
                    return { done: false, value: { choices: [{ delta: { content: 'boom' } }] } };
                  }
                  return { done: true, value: undefined };
                },
                return: iterReturnErr,
              };
            },
          }),
        },
      },
    };
    const completeErr = openAiCompatible({ client: errClient, model: 'deepseek-chat' });
    await expect(completeErr({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onDelta: () => { throw new Error('downstream_delta_error'); },
    })).rejects.toThrow('downstream_delta_error');
    expect(iterReturnErr).toHaveBeenCalledTimes(1);

    const iterReturnOk = vi.fn(async () => ({ done: true, value: undefined }));
    const okClient = {
      chat: {
        completions: {
          create: async () => ({
            [Symbol.asyncIterator]() {
              let idx = 0;
              const items = [
                { choices: [{ delta: { content: 'ok' } }] },
                { choices: [{ delta: {}, finish_reason: 'stop' }] },
              ];
              return {
                async next() {
                  if (idx < items.length) return { done: false, value: items[idx++] };
                  return { done: true, value: undefined };
                },
                return: iterReturnOk,
              };
            },
          }),
        },
      },
    };
    const completeOk = openAiCompatible({ client: okClient, model: 'deepseek-chat' });
    const res = await completeOk({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], tools: [], onDelta: () => {} });
    expect(res.text).toBe('ok');
    expect(iterReturnOk).not.toHaveBeenCalled();
  });

  it('openAiResponses calls iter.return() on onDelta throw and on error event, not on normal completion', async () => {
    const iterReturnErrorEvent = vi.fn(async () => ({ done: true, value: undefined }));
    const errorEventClient = {
      responses: {
        create: async () => ({
          [Symbol.asyncIterator]() {
            let sent = false;
            return {
              async next() {
                if (!sent) {
                  sent = true;
                  return { done: false, value: { type: 'error', code: 'server_error' } };
                }
                return { done: true, value: undefined };
              },
              return: iterReturnErrorEvent,
            };
          },
        }),
      },
    };
    const completeErrEvt = openAiResponses({ client: errorEventClient, model: 'gpt-5' });
    await expect(completeErrEvt({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onDelta: () => {},
    })).rejects.toMatchObject({ message: 'openai_response_failed', code: 'server_error' });
    expect(iterReturnErrorEvent).toHaveBeenCalledTimes(1);

    const iterReturnDelta = vi.fn(async () => ({ done: true, value: undefined }));
    const deltaClient = {
      responses: {
        create: async () => ({
          [Symbol.asyncIterator]() {
            let sent = false;
            return {
              async next() {
                if (!sent) {
                  sent = true;
                  return { done: false, value: { type: 'response.output_text.delta', delta: 'hi' } };
                }
                return { done: true, value: undefined };
              },
              return: iterReturnDelta,
            };
          },
        }),
      },
    };
    const completeDelta = openAiResponses({ client: deltaClient, model: 'gpt-5' });
    await expect(completeDelta({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onDelta: () => { throw new Error('ui_stream_closed'); },
    })).rejects.toThrow('ui_stream_closed');
    expect(iterReturnDelta).toHaveBeenCalledTimes(1);
  });
});

describe('PR-A3: hidden legacyTools removed from agent loop (deep review & chat)', () => {
  it('rejects hidden legacy tool names (hero_abilities, build_check, tempo_report) as unknown_tool', async () => {
    const seenReview: any[] = [];
    let step = 0;
    const reviewComplete = async (o: any) => {
      seenReview.push(JSON.parse(JSON.stringify(o)));
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [
            { id: 'l1', name: 'hero_abilities', args: { hero: 'beastmaster' } },
            { id: 'l2', name: 'build_check', args: { hero: 'beastmaster' } },
            { id: 'l3', name: 'tempo_report', args: { hero: 'beastmaster' } },
          ],
        };
      }
      return {
        text: '',
        toolCalls: [{
          id: 's',
          name: 'submit_review',
          args: {
            verdict: 'Test verdict.',
            highlights: [],
            findings: [],
            chapters: [],
            blind_spots: [],
          },
        }],
      };
    };
    await runDeepReview({ complete: reviewComplete, trace, hero: 'beastmaster', lang: 'en' });
    const toolReplies = seenReview[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content));
    expect(toolReplies).toHaveLength(3);
    for (const r of toolReplies) {
      expect(r.error).toBe('unknown_tool');
      expect(r.tools).toHaveLength(AGENT_TOOLS.length + 1);
      expect(r.tools).not.toContain('hero_abilities');
      expect(r.tools).not.toContain('build_check');
      expect(r.tools).not.toContain('tempo_report');
    }

    const seenChat: any[] = [];
    let cStep = 0;
    const chatComplete = async (o: any) => {
      seenChat.push(JSON.parse(JSON.stringify(o)));
      cStep += 1;
      if (cStep === 1) {
        return { text: '', toolCalls: [{ id: 'c1', name: 'item_info', args: { item: 'blink' } }] };
      }
      return { text: 'Checked.', toolCalls: [] };
    };
    await runChat({ complete: chatComplete, trace, hero: 'beastmaster', lang: 'en', question: 'What is Blink?' });
    const chatReply = JSON.parse(seenChat[1].messages.find((m: any) => m.role === 'tool').content);
    expect(chatReply.error).toBe('unknown_tool');
    expect(chatReply.tools).not.toContain('item_info');
  });
});

describe('PR-A3: Focus Card compat deprecation, single-source SKILL metadata & Wiki counts', () => {
  it('HTTP contract and service accept legacy focus_key / active_focus without error and share one canonical cache key', async () => {
    const blobs = new Map<string, any>();
    const svc = createAgentService({
      traces: { get: async () => trace },
      docs: {
        get: async (k: string) => blobs.get(k) ?? null,
        put: async (k: string, v: any) => { blobs.set(k, v); },
        delete: async (k: string) => { blobs.delete(k); },
      },
    });

    // Legacy clients sending focus_key or active_focus (even malformed legacy strings) are accepted and ignored.
    const q: any = parseReviewQuery(svc, { hero: 'beastmaster', lang: 'en', focus_key: 'legacy-garbage-key' });
    expect(q.error).toBeUndefined();
    expect(q.focusKey).toBeUndefined();

    const p: any = parseReviewPostBody(svc, { hero: 'beastmaster', lang: 'en', active_focus: { anything: 'legacy' } });
    expect(p.error).toBeUndefined();
    expect(p.activeFocus).toBeUndefined();

    const c: any = parseChatBody({ hero: 'beastmaster', question: 'Why?', focus_key: 'legacy-key' });
    expect(c.error).toBeUndefined();
    expect(c.focusKey).toBeUndefined();

    const fb: any = parseFeedbackPostBody(svc, {
      hero: 'beastmaster',
      lang: 'en',
      version: 141,
      finding: 0,
      title: 'Roar',
      rating: 'right',
      id: 'abc123456789',
      focus_key: 'legacy-key',
    });
    expect(fb.error).toBeUndefined();
    expect(fb.focusKey).toBeUndefined();
  });

  it('replaces deprecated DSH dota2ai_focus_check with dota2ai_player_history, derives SKILL metadata from SKILL.md, and keeps Wiki SKILL counts aligned with meta.json', () => {
    expect((DSH_TOOL_DOCS as any).focus_check).toBeUndefined();
    expect(DSH_TOOL_DOCS.player_history.description).toContain('player-history.json');
    const dshSkillMd = readFileSync(new URL('../../packages/dsh/skills/dota2ai/SKILL.md', import.meta.url), 'utf8');
    const fm: Record<string, string> = parseSkillFrontmatter(dshSkillMd);
    const reg = skillRegistration();
    expect(SKILL.name).toBe(fm.name);
    expect(SKILL.description).toBe(fm.description);
    expect(reg.description).toBe(fm.description);
    expect(reg.content).toContain('draft_blueprint');
    expect(dshSkillMd).toContain('dota2ai_player_history');
    expect(dshSkillMd).not.toContain('dota2ai_focus_check');

    const dshReadme = readFileSync(new URL('../../packages/dsh/README.md', import.meta.url), 'utf8');
    expect(dshReadme).toContain('`dota2ai_player_history`');
    expect(dshReadme).not.toContain('`dota2ai_focus_check`');

    const wikiMeta = JSON.parse(readFileSync(new URL('../../lib/data/wiki/data/meta.json', import.meta.url), 'utf8'));
    const wikiSkillMd = readFileSync(new URL('../../packages/cli/skills/dota2-wiki/SKILL.md', import.meta.url), 'utf8');
    expect(wikiSkillMd).toContain(`${wikiMeta.counts.mechanisms} mechanisms`);
    expect(wikiSkillMd).toContain(`${wikiMeta.counts.formulas} visually transcribed formulas`);
    expect(wikiSkillMd).toContain(`${wikiMeta.counts.tables} embedded interaction tables`);
    expect(wikiSkillMd).toContain(`${wikiMeta.counts.heroes} heroes`);
    expect(wikiSkillMd).toContain(`${wikiMeta.counts.items} active shop/neutral/drop items`);
    expect(wikiSkillMd).toContain('topics: ["bkb", "break", "dispel"]');
  });

  it('documents zero server-side account PII persistence invariant in AGENTS.md and .cursor/rules', () => {
    const agentsMd = readFileSync(new URL('../../AGENTS.md', import.meta.url), 'utf8');
    const cursorRules = readFileSync(new URL('../../.cursor/rules/dota2-coach-invariants.mdc', import.meta.url), 'utf8');
    expect(agentsMd).toMatch(/Zero server-side account PII persistence/i);
    expect(cursorRules).toMatch(/Zero server-side account PII persistence/i);
  });

  it('supports item_analysis mode="pro_items" to return full pro_items:<hero> without bloating mode="full"', async () => {
    const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' })!;
    const proOnly: any = await kit.runTool('item_analysis', { hero: 'beastmaster', mode: 'pro_items' });
    expect(proOnly.ref).toBe('pro_items:beastmaster');
    expect(proOnly.mid_game_items).toBeTruthy();
    expect(proOnly.mid_game_items.pro_games).toBeGreaterThan(0);

    const full: any = await kit.runTool('item_analysis', { hero: 'beastmaster' });
    expect(full.pro_items.ref).toBe('pro_items:beastmaster');
    expect(full.pro_items).not.toHaveProperty('mid_game_items');
    expect(full.build.most_built_by_pros_on_this_hero).toBeTruthy();
  });
});
