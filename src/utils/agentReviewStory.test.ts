import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runDeepReview, SUBMIT_REVIEW, TEMPO_PHASES } from '../../lib/agent/deepReview.js';
import { tempoCheckOf } from '../../lib/agent/review/verify.js';
import { applyTranslation, extractTranslatable } from '../../lib/agent/review/translate.js';

/** Chronological War Room tempo checks (`game_plan.tempo_check[]`): verified row by row, normalized cleanly, and translated strictly. */
const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const scripted = (replies: any[]) => { const seen: any[] = []; let i = 0; return { seen, complete: async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; } }; };
const call = (name: string, args: any, id: string) => ({ id, name, args });
const investigate = { toolCalls: [
  call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
  call('death_context', { hero: 'beastmaster', index: 9 }, 'c'),
] };
const finding = {
  title: '咆哮没有留给幻影刺客',
  claim: '27:27 你的咆哮吼中了开着 BKB 的幻影刺客。',
  actions: [{ when: '幻影刺客开启黑皇杖时', do: '把原始咆哮留给她', why: '原始咆哮无视减益免疫' }],
  evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中开着 BKB 的幻影刺客' }],
};
const tempoCheck = [
  { phase: 'mid', should: '把原始咆哮留给开黑皇杖的核心。', actual: '27:27 咆哮吼中开着 BKB 的幻影刺客，她 11 秒后（27:38）阵亡。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中开着 BKB 的幻影刺客' }] },
  // A number no tool said: this row goes.
  { phase: 'early', should: '对线稳住补刀。', actual: '经济落后 9,876。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮' }] },
  // One evidence item cites a missing record: that item goes, the row stays on the valid record.
  { phase: 'late', should: '避免留着大招阵亡。', actual: '36:05 满血 2915 阵亡，咆哮就绪没放。', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 2915 阵亡' }, { refs: ['fight:99'], fact: '落后' }] },
];
const submit = (extra: any = {}) => ({
  toolCalls: [call('submit_review', {
    verdict: '咆哮没有留给幻影刺客。',
    highlights: [],
    findings: [finding],
    game_plan: { main_reason: 'your_play', why: '27:27 吼中了开黑皇杖的幻影刺客，36:05 留大阵亡。', tempo_check: tempoCheck },
    blind_spots: [],
    ...extra,
  }, 's')],
});

describe('chronological War Room tempo_check (v149)', () => {
  it('carries only an ordered pair on opposing teams attached to surviving evidence, without accepting a model clock or URL', async () => {
    const pick = {ref:'cast:beastmaster:primal_roar:6', ally:'beastmaster', enemy:'phantom_assassin'};
    const reply = submit({watch:[
      {...pick, ref:'death:beastmaster:777'},
      {...pick, enemy:'sven'},
      {...pick, clock:'42:30', url:'http://untrusted.invalid', reason:'unverified'},
      pick,
    ]});
    const result:any = await runDeepReview({complete:scripted([investigate,reply,reply]).complete,trace,hero:'beastmaster',lang:'zh'});
    expect(result.status).toBe('ok');
    expect(result.review.watch).toEqual([pick]);
    expect(result.review.team_lead_basis).toBeUndefined();
    const submitWithBasis = submit({team_lead_basis:'net_worth'});
    const withIncome:any = await runDeepReview({complete:scripted([investigate,submitWithBasis,submitWithBasis]).complete,
      trace, hero:'beastmaster',lang:'zh',match:{radiant_gold_adv:[0,1,2]}});
    expect(withIncome.review.team_lead_basis).toBe('earned');
  });
  it('schema uses v154 adaptive structure (optional causal story beats, no chapters, no legacy fix, no teamfight_plan)', () => {
    const s: any = SUBMIT_REVIEW.input_schema;
    expect(s.required).toEqual(['verdict', 'highlights', 'findings', 'game_plan', 'blind_spots']);
    for (const deleted of ['chapters', 'opening_note', 'encouragement']) {
      expect(s.properties).not.toHaveProperty(deleted);
    }
    expect(s.properties.story).toMatchObject({ type: 'array', minItems: 0, maxItems: 6 });
    expect(s.properties.story.items.required).toEqual(['title', 'detail', 'evidence']);
    expect(s.properties.findings.items.properties).not.toHaveProperty('fix');
    expect(s.properties.draft_blueprint.properties).not.toHaveProperty('teamfight_plan');
    expect(s.properties.game_plan.properties.tempo_check.items.required).toEqual(['phase', 'should', 'actual', 'evidence']);
    expect(s.properties.game_plan.properties.tempo_check.items.properties.phase.enum).toEqual(TEMPO_PHASES);
    expect(TEMPO_PHASES).toEqual(['early', 'mid', 'late']);
  });

  it('ships only the tempo_check rows and evidence items that hold, and names bad rows in repair', async () => {
    const m = scripted([investigate, submit(), submit()]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'Beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.review.game_plan.tempo_check.map((c: any) => [c.phase, c.evidence.map((e: any) => e.refs[0])])).toEqual([
      ['mid', ['cast:beastmaster:primal_roar:6']],
      ['late', ['death:beastmaster:9']],
    ]);
    expect(r.review.game_plan.tempo_check[0].evidence[0].clock).toBe('27:27');
    const repair = m.seen.find((s: any) => JSON.stringify(s.messages).includes('unsupported_facts'));
    expect(JSON.stringify(repair.messages)).toContain('game_plan.tempo_check[1]');
  });

  it('tempoCheckOf drops rows without holding evidence or with invalid/duplicate phase while soft notes remove nothing', () => {
    const refs = new Map([['death:x:1', { at: 65 }]]);
    const list = [
      { phase: 'early', should: 'Hold lane.', actual: 'Held lane.', evidence: [{ refs: ['death:x:1'], fact: 'f' }] },
      { phase: 'mid', should: 'Take fights.', actual: 'Fought well.', evidence: [{ refs: ['death:x:1'], fact: 'f' }] },
      { phase: 'early', should: 'Dup.', actual: 'Dup.', evidence: [{ refs: ['death:x:1'], fact: 'f' }] },
      { phase: 'unknown', should: 'Bad phase.', actual: 'Bad.', evidence: [{ refs: ['death:x:1'], fact: 'f' }] },
    ];
    const kept = tempoCheckOf(list, [{ where: 'plan_tempo_evidence', index: 1, item: 0, kind: 'ref' }, { where: 'plan_tempo', index: 0, kind: 'english', soft: true }] as any, refs as any);
    expect(kept).toEqual([{ phase: 'early', should: 'Hold lane.', actual: 'Held lane.', evidence: [{ refs: ['death:x:1'], clock: '1:05', fact: 'f' }] }]);
  });
});

describe('translating a v149 review with tempo_check', () => {
  const base: any = {
    verdict: 'v 27:27',
    highlights: [],
    findings: [],
    game_plan: {
      main_reason: 'your_play',
      why: '27:27 团战关键。',
      tempo_check: [{ phase: 'mid', should: '把咆哮留给核心。', actual: '27:27 吼中，11 秒后阵亡。', evidence: [{ refs: ['cast:x:1'], clock: '27:27', fact: '27:27 吼中' }] }],
      evidence: [],
    },
    blind_spots: [],
  };

  it('extracts and merges translated tempo_check while preserving phase, refs, and clocks', () => {
    const x: any = extractTranslatable(base);
    expect(x.game_plan.tempo_check).toEqual([{ should: '把咆哮留给核心。', actual: '27:27 吼中，11 秒后阵亡。', evidence: ['27:27 吼中'] }]);
    const t: any = applyTranslation(base, {
      verdict: 'v 27:27',
      highlights: [],
      findings: [],
      game_plan: {
        why: 'The 27:27 fight was key.',
        tempo_check: [{ should: 'Hold Roar for carry.', actual: 'Roared her at 27:27; died 11 s later.', evidence: ['Roared her at 27:27'] }],
        evidence: [],
      },
      blind_spots: [],
    }, 'en');
    expect(t.game_plan.tempo_check[0]).toEqual({
      phase: 'mid',
      should: 'Hold Roar for carry.',
      actual: 'Roared her at 27:27; died 11 s later.',
      evidence: [{ refs: ['cast:x:1'], clock: '27:27', fact: 'Roared her at 27:27' }],
    });
  });

  it('refuses a translation that alters a number in tempo_check', () => {
    expect(applyTranslation(base, {
      verdict: 'v 27:27',
      highlights: [],
      findings: [],
      game_plan: {
        why: 'The 27:27 fight was key.',
        tempo_check: [{ should: 'Hold Roar for carry.', actual: 'Roared her at 27:27; died 12 s later.', evidence: ['Roared her at 27:27'] }],
        evidence: [],
      },
      blind_spots: [],
    }, 'en')).toBeNull();
  });
});
