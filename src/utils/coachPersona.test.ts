import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ALL_COACH_IDS,
  DEFAULT_PVE_COACH_ID,
  DEFAULT_PVP_COACH_ID,
  PLAYED_HERO_COACH_ID,
  SIGNATURE_COACHES,
  SIGNATURE_COACH_IDS,
  buildBriefingScenes,
  coachPersonaPromptAddendum,
  moodLabel,
  narrateToolStep,
  parseClockSec,
  parseCoachId,
  resolveCoachPersona,
} from '../../lib/agent/coachPersona.js';
import { chatSystem, parseChatBody, runChat } from '../../lib/agent/chat.js';
import { midwaySystem, parseMidwayBody } from '../../lib/agent/midway/advisor.js';
import { parsePlayerCoachBody } from '../../lib/agent/playerReview/schema.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const trace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);

const sampleReview = {
  schema: 'dota2.ai/deep-review@1',
  match_id: 9100904020,
  hero: 'beastmaster',
  lang: 'zh',
  verdict: '27:27 那波大招没留给开了 BKB 的幻影刺客，高地团直接崩盘。',
  highlights: [
    {
      title: '12:10 单杀下路双人',
      detail: '12:10 配合召唤物越塔击杀敌方双人组并拔掉一塔。',
      evidence: [{ refs: ['fights:beastmaster:1'], clock: '12:10', fact: '12:10 越塔双杀' }],
    },
  ],
  findings: [
    {
      title: 'BKB 期间必须留住咆哮',
      claim: '27:27 你在幻影刺客开 BKB 前交掉咆哮，导致团战白给。',
      actions: [
        {
          when: '看到幻影刺客闪烁进场并开启黑皇杖时',
          do: '第一时间把原始咆哮交在她身上打断输出窗口。',
          why: '原始咆哮无视减益免疫，是全队唯一稳定反手。',
          items: ['black_king_bar', 'blink'],
        },
      ],
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 提前交掉咆哮' }],
    },
    {
      title: '肉山团前先清中路兵线',
      claim: '22:15 兵线压在二塔下时直接开团，丢了肉山节奏。',
      actions: [
        {
          when: '肉山刷新前 30 秒',
          do: '先用野性之斧推过河道兵线再集合控盾。',
          why: '迫使对手分人回防。',
          items: [],
        },
      ],
      evidence: [{ refs: ['roshan:1'], clock: '22:15', fact: '22:15 肉山团失利' }],
    },
  ],
  game_plan: {
    main_reason: 'your_play',
    why: '中期两次关键团战的先手目标选择决定了胜负。',
    evidence: [{ refs: ['fights:beastmaster:4'], clock: '27:27', fact: '27:27 关键团战' }],
  },
  blind_spots: ['录像不包含视野信息。'],
};

describe('Hero Digital-Human Coach Persona Engine (lib/agent/coachPersona.js)', () => {
  it('exposes 6 signature mentors + dynamic played_hero across all 4 languages with valid render assets', () => {
    expect(SIGNATURE_COACH_IDS).toEqual(['axe', 'invoker', 'crystal_maiden', 'legion_commander', 'oracle', 'gyrocopter']);
    expect(ALL_COACH_IDS).toEqual([...SIGNATURE_COACH_IDS, PLAYED_HERO_COACH_ID]);
    expect(DEFAULT_PVP_COACH_ID).toBe('axe');
    expect(DEFAULT_PVE_COACH_ID).toBe('gyrocopter');

    for (const lang of ['en', 'zh', 'ru', 'es']) {
      for (const sig of SIGNATURE_COACHES) {
        const meta = resolveCoachPersona(sig.id, { lang });
        expect(meta.id).toBe(sig.id);
        expect(meta.heroKey).toBe(sig.heroKey);
        expect(meta.name.length).toBeGreaterThan(1);
        expect(meta.archetype.length).toBeGreaterThan(1);
        expect(meta.tagline.length).toBeGreaterThan(5);
        expect(meta.greeting.length).toBeGreaterThan(5);
        expect(meta.leadIns.opening.length).toBeGreaterThan(3);
        expect(meta.voice.pitch).toBeGreaterThan(0.5);
        expect(meta.voice.rate).toBeGreaterThan(0.5);
      }

      const played = resolveCoachPersona('played_hero', {
        matchHeroKey: 'antimage',
        matchHeroName: lang === 'zh' ? '敌法师' : 'Anti-Mage',
        lang,
      });
      expect(played.id).toBe('played_hero');
      expect(played.isPlayedHero).toBe(true);
      expect(played.heroKey).toBe('antimage');
      expect(played.name).toBe(lang === 'zh' ? '敌法师' : 'Anti-Mage');
    }

    expect(parseCoachId('AXE')).toBe('axe');
    expect(parseCoachId('played_hero')).toBe('played_hero');
    expect(parseCoachId('invalid_coach')).toBeNull();
    expect(parseCoachId(null)).toBeNull();
    expect(moodLabel('shocked', 'zh')).toBe('致命警报');
    expect(parseClockSec('27:27')).toBe(1647);
    expect(parseClockSec('-0:30')).toBe(-30);
    expect(parseClockSec('not a clock')).toBeNull();
  });

  it('deterministically transforms a verified review into minimap-synced theater scenes without inventing numbers', () => {
    const briefing = buildBriefingScenes(sampleReview, {
      coachId: 'axe',
      lang: 'zh',
      heroKey: 'beastmaster',
      heroName: '兽王',
      won: false,
    });
    expect(briefing.coach.id).toBe('axe');
    expect(briefing.overallMood).toBe('stern');
    expect(briefing.scenes.map((s) => s.kind)).toEqual(['opening', 'mistake', 'mistake', 'highlight', 'drill']);

    // Scene 0 = opening verdict with first turning clock
    expect(briefing.scenes[0].line).toBe(sampleReview.verdict);
    expect(briefing.scenes[0].clockSec).toBe(27 * 60 + 27);

    // Scene 1 = urgent BKB finding triggers 'shocked' mood and preserves exact verified claim + cue + items
    expect(briefing.scenes[1].mood).toBe('shocked');
    expect(briefing.scenes[1].line).toBe(sampleReview.findings[0].claim);
    expect(briefing.scenes[1].clockSec).toBe(27 * 60 + 27);
    expect(briefing.scenes[1].cue?.items).toEqual(['black_king_bar', 'blink']);
    expect(briefing.scenes[1].quickQuestions.length).toBeGreaterThanOrEqual(2);

    // Highlight scene = 'proud' mood with exact 12:10 clock
    expect(briefing.scenes[3].mood).toBe('proud');
    expect(briefing.scenes[3].clockSec).toBe(12 * 60 + 10);

    // Drill order distilled verbatim from findings[0].actions[0]
    expect(briefing.drillOrder?.do).toBe(sampleReview.findings[0].actions[0].do);
    expect(briefing.drillOrder?.items).toEqual(['black_king_bar', 'blink']);

    // Calm mentor Crystal Maiden frames losses empathetically instead of stern/shocked
    const cmBriefing = buildBriefingScenes(sampleReview, {
      coachId: 'crystal_maiden',
      lang: 'en',
      heroKey: 'beastmaster',
      won: false,
    });
    expect(cmBriefing.overallMood).toBe('empathetic');
    expect(cmBriefing.scenes[1].mood).toBe('empathetic');
  });

  it('narrates live tool steps in character across languages and falls back cleanly for unknown tools', () => {
    expect(narrateToolStep('axe', 'death_context', 'zh')).toContain('怎么死');
    expect(narrateToolStep('invoker', 'item_analysis', 'en')).toContain('craft');
    expect(narrateToolStep('gyrocopter', 'pve_replay_death_audit', 'zh')).toContain('Boss');
    expect(narrateToolStep('axe', 'unknown_tool_xyz', 'en')).toBeNull();
  });

  it('keeps default prompts byte-identical when coach is omitted and enforces fact-first guardrails when coach is active', () => {
    expect(coachPersonaPromptAddendum(null, 'en')).toBe('');
    expect(coachPersonaPromptAddendum('bad_id', 'zh')).toBe('');
    expect(chatSystem('zh')).toBe(chatSystem('zh', null));
    expect(midwaySystem('en')).toBe(midwaySystem('en', null));

    const axeChat = chatSystem('zh', 'axe');
    expect(axeChat).toContain('HERO DIGITAL-HUMAN COACH PERSONA (斧王)');
    expect(axeChat).toContain('FACTUALITY OVERRIDES PERSONA');

    const playedChat = chatSystem('en', 'played_hero', { matchHeroKey: 'beastmaster', matchHeroName: 'Beastmaster' });
    expect(playedChat).toContain('HERO DIGITAL-HUMAN COACH PERSONA (Beastmaster)');

    const gyroPve = midwaySystem('zh', 'gyrocopter');
    expect(gyroPve).toContain('HERO DIGITAL-HUMAN COACH PERSONA (矮人直升机)');

    expect(parseChatBody({ hero: 'beastmaster', question: 'Why?', coach: 'invoker' })).toMatchObject({ coach: 'invoker' });
    expect(parseChatBody({ hero: 'beastmaster', question: 'Why?', coach: 'bogus' }).coach).toBeUndefined();
    expect(parseMidwayBody({ hero: 'sniper', mode: 'ask', question: 'How to clear N5?', coach: 'gyrocopter' })).toMatchObject({ coach: 'gyrocopter' });
    expect(parsePlayerCoachBody({ mode: 'diagnosis', coach: 'oracle' })).toMatchObject({ coach: 'oracle' });
  });

  it('preserves strict verifyText fact checking inside runChat even when Hero Coach persona is enabled', async () => {
    const seenSystems: string[] = [];
    const out: any = await runChat({
      complete: async (opts: any) => {
        seenSystems.push(opts.system);
        return { text: 'Axe says you played Beastmaster in this game. At 19:19 you wasted 99999 gold.' };
      },
      trace,
      hero: 'beastmaster',
      lang: 'en',
      coach: 'axe',
      question: 'Summary?',
    });
    expect(seenSystems[0]).toContain('HERO DIGITAL-HUMAN COACH PERSONA (Axe)');
    expect(out.status).toBe('ok');
    expect(out.text).toContain('Beastmaster');
    // Unverified hallucinated clock and number are still stripped even in Axe persona mode!
    expect(out.text).not.toContain('99999');
    expect(out.text).not.toContain('19:19');
    expect(out.unverified).toEqual([
      { kind: 'time', text: '19:19' },
      { kind: 'number', text: '99999' },
    ]);
  });
});
