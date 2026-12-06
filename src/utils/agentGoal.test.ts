import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runDeepReview } from '../../lib/agent/deepReview.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());

describe('the review does not emit mechanical next-game goals', () => {
  const call = (name: string, args: any, id: string) => ({ id, name, args });
  const finding = (title: string) => ({ title, claim: 'c', evidence: [{ refs: ['pro_items:beastmaster'], fact: 'x' }], actions: [{ when: '出装阶段', do: '按节奏补关键装。', why: '参考职业出装。' }] });
  const model = (submit: any) => { let i = 0; const replies = [{ toolCalls: [call('item_analysis', { hero: 'beastmaster' }, 'p')] }, { toolCalls: [call('submit_review', submit, 's')] }]; return async () => replies[Math.min(i++, 1)]; };
  const base = {
    verdict: '出装思路。',
    game_plan: {
      main_reason: 'your_play',
      why: '对照职业出装顺序。',
      tempo_check: [
        { phase: 'early', should: '前期稳住经济。', actual: '对照职业出装。', evidence: [{ refs: ['pro_items:beastmaster'], fact: '参考职业出装。' }] },
        { phase: 'mid', should: '核心装优先。', actual: '核心装优先。', evidence: [{ refs: ['pro_items:beastmaster'], fact: '参考出装顺序。' }] },
      ],
    },
    blind_spots: [],
  };

  it('omits review.goal even when a model supplies a legacy goal payload', async () => {
    const r: any = await runDeepReview({ complete: model({ ...base, findings: [finding('a'), finding('build')], goal: { kind: 'hold_item', items: ['blink', 'black_king_bar'], finding: 2 } }), trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.review).not.toHaveProperty('goal');
    const r2: any = await runDeepReview({ complete: model({ ...base, findings: [finding('a'), finding('build')], goal: { kind: 'fewer_deaths', finding: 2 } }), trace, hero: 'beastmaster', lang: 'zh' });
    expect(r2.status).toBe('ok');
    expect(r2.review).not.toHaveProperty('goal');
  });
});
