// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HeroCoachStage } from './HeroCoachStage';
import { HeroBriefingTheater } from '../agent/HeroBriefingTheater';
import { getCoachPreferences } from './coachStore';
import type { DeepReview } from '../agent/api';

const SAMPLE_REVIEW: DeepReview = {
  schema: 'dota2.ai/review@1',
  match_id: 9100904020,
  hero: 'beastmaster',
  lang: 'zh',
  verdict: '30:34 幻影刺客开 7 秒 BKB 时你的大招还在 66 秒冷却，这波没控住直接把局送了。',
  blind_spots: [],
  highlights: [
    {
      title: '22:57 精准先手',
      detail: '22:57 绕后吼住对面双核，瞬间拿下二塔。',
      evidence: [{ clock: '22:57', fact: '原始咆哮命中幻影刺客', refs: ['fight:3'] }],
    },
  ],
  findings: [
    {
      title: '大招留给错误目标',
      claim: '30:25 把原始咆哮交给了瘟疫法师，9 秒后 30:34 幻影刺客开 BKB 切入无人可管。',
      evidence: [{ clock: '30:25', fact: '30:25 原始咆哮施放于瘟疫法师', refs: ['cast:beastmaster:30:25'] }],
      actions: [
        {
          when: '幻影刺客 BKB 就绪且未露头时',
          do: '绝不把原始咆哮先手交给前排，死盯幻影刺客进场秒吼。',
          why: '原始咆哮是全队唯一无视技能免疫控制。',
          items: ['blink'],
        },
      ],
    },
  ],
  game_plan: {
    why: '20 分钟前带队推外塔压缩幻影刺客发育空间。',
    evidence: [{ clock: '30:34', fact: '幻影刺客 7 秒 BKB 造成 8524 伤害', refs: ['window:pa:30:34'] }],
  },
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('HeroCoachStage & HeroBriefingTheater', () => {
  it('renders the default 2.5D hero coach, switches between 6 mentors and played_hero, and persists locally', () => {
    const onSelect = vi.fn();
    render(
      <HeroCoachStage
        lang="zh"
        surface="pvp"
        matchHeroKey="beastmaster"
        matchHeroName="兽王"
        mood="stern"
        onSelectCoach={onSelect}
      />,
    );

    const stage = screen.getByRole('region', { name: 'Dota 2 英雄数字人教练' });
    expect(stage.getAttribute('data-coach')).toBe('axe');
    expect(stage.getAttribute('data-hero')).toBe('axe');
    expect(stage.getAttribute('data-mood')).toBe('stern');

    // Switch to Crystal Maiden
    fireEvent.click(screen.getByRole('button', { name: '水晶室女' }));
    expect(stage.getAttribute('data-coach')).toBe('crystal_maiden');
    expect(stage.getAttribute('data-hero')).toBe('crystal_maiden');
    expect(getCoachPreferences().pvpCoach).toBe('crystal_maiden');
    expect(onSelect).toHaveBeenCalledWith('crystal_maiden');

    // Switch to played_hero ("本局英雄 · 兽王")
    fireEvent.click(screen.getByRole('button', { name: /本局英雄/ }));
    expect(stage.getAttribute('data-coach')).toBe('played_hero');
    expect(stage.getAttribute('data-hero')).toBe('beastmaster');
    expect(getCoachPreferences().pvpCoach).toBe('played_hero');
  });

  it('steps through deterministic briefing scenes, syncs minimap clock, sends live interrupt questions, and saves the match decision locally', () => {
    const onJumpTime = vi.fn();
    const onSendQuestion = vi.fn();

    render(
      <HeroBriefingTheater
        matchId="9100904020"
        review={SAMPLE_REVIEW}
        lang="zh"
        heroKey="beastmaster"
        heroName="兽王"
        won={false}
        onJumpTime={onJumpTime}
        onSendQuestion={onSendQuestion}
      />,
    );

    // Scene 0: Opening verdict with clickable minimap clock jump (30:34 = 1834s)
    expect(screen.getByText(/斧王看完录像了/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /跳地图 30:34/ }));
    expect(onJumpTime).toHaveBeenCalledWith(1834);

    // Step to Scene 1 (Key Turning Point) -> shows actionable When -> Do cue & interrupt ask chip with scene refs
    fireEvent.click(screen.getByRole('button', { name: '下一幕' }));
    expect(screen.getByText(/绝不把原始咆哮先手交给前排/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /30:25 这波我第一步具体应该怎么做/ }));
    expect(onSendQuestion).toHaveBeenCalledWith(
      '30:25 这波我第一步具体应该怎么做？',
      { label: '大招留给错误目标', refs: ['cast:beastmaster:30:25'] },
    );

    // Save the final decision without offering a next-game assignment
    const tabs = screen.getAllByRole('tab');
    fireEvent.click(tabs[tabs.length - 1]);
    expect(document.body.textContent).not.toMatch(/下局|下一局|军令/);
    const pinBtn = screen.getByRole('button', { name: '收藏这波' });
    fireEvent.click(pinBtn);
    expect(screen.getByRole('button', { name: '已收藏这波 ✓' })).toBeTruthy();
    expect(getCoachPreferences().drills).toHaveLength(1);
    expect(getCoachPreferences().drills[0].matchId).toBe('9100904020');
    // The verdict and the decision have different verified clocks.
    expect(getCoachPreferences().drills[0].clockSec).toBe(30*60+25);
  });

  it('speaks persona.greeting via Web SpeechSynthesis when Voice is enabled on a greeting-only stage (PvE/Home)', () => {
    const speak = vi.fn();
    const cancel = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      pitch = 1;
      rate = 1;
      constructor(t: string) { this.text = t; }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    try {
      render(<HeroCoachStage lang="zh" surface="pve" compact />);
      fireEvent.click(screen.getByRole('button', { name: /语音播报/ }));
      expect(speak).toHaveBeenCalledTimes(1);
      expect((speak.mock.calls[0][0] as FakeUtterance).text).toContain('木偶王');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolves briefing scene evidence through EvidenceCard (/evidence) with review evidenceContext instead of static model prose', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ref: 'window:pa:30:34',
      kind: 'totals',
      record: { hero: 'phantom_assassin', damage: 8524 },
      names: { phantom_assassin: '幻影刺客' },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <HeroBriefingTheater
          matchId="9100904020"
          review={SAMPLE_REVIEW}
          lang="zh"
          heroKey="beastmaster"
          heroName="兽王"
          evidenceContext={{ model: 'deepseek-flash', version: 166 }}
        />,
      );
      fireEvent.click(screen.getByText(/核对本幕录像原始记录/));
      fireEvent.click(screen.getByRole('button', { name: /数据|记录|Data|30:34/i }));
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const calledUrl = String((fetchMock.mock.calls[0] as unknown[])[0]);
      expect(calledUrl).toContain('/api/agent/9100904020/evidence');
      expect(calledUrl).toContain('ref=window%3Apa%3A30%3A34');
      expect(calledUrl).toContain('model=deepseek-flash');
      expect(calledUrl).toContain('version=166');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('compact review walkthrough', () => {
  const compact = (review: DeepReview) => (
    <HeroBriefingTheater matchId="9100904020" review={review} lang="zh"
      heroKey="beastmaster" heroName="兽王" collapsible />
  );

  it('opens the final cue in one step and unmounts the coach again on collapse', () => {
    const { container } = render(compact(SAMPLE_REVIEW));
    expect(screen.queryByRole('button', { name: '下局怎么练' })).toBeNull();
    const next = screen.getByRole('button', { name: '本局关键选择' });
    const panel = document.getElementById(next.getAttribute('aria-controls')!)!;
    expect(panel.hidden).toBe(true);
    expect(panel.childElementCount).toBe(0);
    fireEvent.click(next);
    expect(panel.hidden).toBe(false);
    expect(next.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '收藏这波' }));
    expect(getCoachPreferences().drills[0].do).toBe(SAMPLE_REVIEW.findings[0].actions![0].do);
    fireEvent.click(screen.getByRole('button', { name: '已保存到本机' }));
    expect(panel.hidden).toBe(true);
    expect(container.querySelector('[role="tablist"]')).toBeNull();
  });

  it('does not advertise a drill when the review has no action or plan', () => {
    render(compact({ ...SAMPLE_REVIEW, findings: [], game_plan: undefined }));
    expect(screen.queryByRole('button', { name: '本局关键选择' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /听教练讲这局/ }));
    expect(screen.getByText(/斧王看完录像了/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '收藏这波' })).toBeNull();
  });
});
