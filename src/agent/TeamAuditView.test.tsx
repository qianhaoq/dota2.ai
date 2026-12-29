// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AgentHero, TeamAuditReport, TeamAuditResponse } from './api';
import { TeamAuditView } from './TeamAuditView';
import { formatTeamAuditShareCard, teamAuditShareUrl } from './teamAuditShare';

vi.mock('./MomentReplay', () => ({
  MomentReplay: ({ matchId, hero, t }: { matchId: string; hero: string; t: number }) => (
    <div data-testid="mock-moment-replay">{`replay:${matchId}:${hero}:${t}`}</div>
  ),
}));

vi.mock('./EvidenceCard', () => ({
  EvidenceRecordView: ({ data }: { data: { ref: string } }) => (
    <div data-testid="mock-evidence-record">{`record:${data.ref}`}</div>
  ),
}));

const fetchEvidenceMock = vi.fn(async (_matchId: string, _hero: string, _lang: string, ref: string, _ctx?: unknown) => ({
  status: 'ok' as const,
  ref,
  kind: 'death',
  record: { ref, clock: '1:20' },
  names: { undying: 'Undying' },
}));

vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api');
  return {
    ...actual,
    fetchEvidence: (...args: Parameters<typeof actual.fetchEvidence>) => fetchEvidenceMock(...args),
  };
});

const SAMPLE_ROSTER: AgentHero[] = [
  { hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王', ru: 'Axe' },
  { hero: 'sven', team: 'dire', hero_id: 18, en: 'Sven', zh: '斯温', ru: 'Sven' },
  { hero: 'beastmaster', team: 'dire', hero_id: 38, en: 'Beastmaster', zh: '兽王', ru: 'Beastmaster' },
  { hero: 'undying', team: 'dire', hero_id: 85, en: 'Undying', zh: '不朽尸王', ru: 'Undying' },
  { hero: 'skywrath_mage', team: 'dire', hero_id: 101, en: 'Skywrath Mage', zh: '天怒法师', ru: 'Skywrath Mage' },
  { hero: 'dark_willow', team: 'dire', hero_id: 119, en: 'Dark Willow', zh: '邪影芳灵', ru: 'Dark Willow' },
];

const SAMPLE_AUDIT_ZH: TeamAuditReport = {
  schema: 'dota2.ai/team-audit@1',
  prompt_version: 1,
  match_id: 9100904020,
  side: 'dire',
  won: false,
  duration_sec: 2551,
  duration_clock: '42:31',
  lang: 'zh',
  tone: 'spicy',
  headline: '夜魇从下路对线崩盘一路雪球滚到 41:57 基地团灭。',
  phases: [
    {
      phase: 'laning',
      window: '0:00–10:00',
      status: 'ok',
      phase_summary: '不朽尸王 1:20 下路白给直接打开缺口。',
      team_shared: false,
      culprits: [
        {
          hero: 'undying',
          position: 5,
          tag: '下路先送一血',
          roast: '不朽尸王在 1:20 被剧毒术士单杀且没有换到人头。',
          evidence: [
            { refs: ['death:undying:1'], clock: '1:20', fact: '1:20 下路未换头阵亡。' },
          ],
        },
      ],
      redeemed: [
        { hero: 'dark_willow', position: 4, note: '邪影芳灵对线期稳住了节奏没有白给。' },
      ],
    },
    {
      phase: 'midgame',
      window: '10:00–25:00',
      status: 'ok',
      phase_summary: '全队中期推进脱节，团战配合不足。',
      team_shared: true,
      culprits: [],
      redeemed: [],
    },
    {
      phase: 'late_fights',
      window: '25:00+',
      status: 'ok',
      phase_summary: '41:57 决胜团 0 换 5 直接交代比赛。',
      team_shared: false,
      culprits: [
        {
          hero: 'sven',
          position: 1,
          tag: '后期双连送',
          roast: '斯温在 39:41 单独阵亡，随后在 41:57 决胜团再次倒下。',
          evidence: [
            { refs: ['death:sven:9'], clock: '39:41', fact: '39:41 团外单独被击杀。' },
            { refs: ['fight:16'], clock: '41:57', fact: '41:57 决胜团夜魇 5 死 0 杀。' },
          ],
        },
      ],
      redeemed: [],
    },
  ],
  reversal_arcs: [
    {
      hero: 'sven',
      from_phase: 'laning',
      to_phase: 'late_fights',
      arc_label: '前期稳健 → 后期上头',
      summary: '斯温对线稳住经济，但 39:41 单独被抓直接影响 41:57 决胜团。',
    },
  ],
  blind_spots: [
    '录像不包含战争迷雾与视野信息。',
    '队内语音与沟通不在录像中。',
  ],
  heroes: [
    { hero: 'sven', position: 1, lane: 'top', kda: { kills: 6, deaths: 10, assists: 8 }, deaths: 10, en: 'Sven', zh: '斯温', ru: 'Sven' },
    { hero: 'beastmaster', position: 3, lane: 'bot', kda: null, deaths: 11, en: 'Beastmaster', zh: '兽王', ru: 'Beastmaster' },
    { hero: 'undying', position: 5, lane: 'bot', kda: null, deaths: 15, en: 'Undying', zh: '不朽尸王', ru: 'Undying' },
    { hero: 'skywrath_mage', position: 2, lane: 'mid', kda: null, deaths: 9, en: 'Skywrath Mage', zh: '天怒法师', ru: 'Skywrath Mage' },
    { hero: 'dark_willow', position: 4, lane: 'top', kda: null, deaths: 6, en: 'Dark Willow', zh: '邪影芳灵', ru: 'Dark Willow' },
  ],
  display_names: {
    sven: '斯温',
    beastmaster: '兽王',
    undying: '不朽尸王',
    skywrath_mage: '天怒法师',
    dark_willow: '邪影芳灵',
  },
  ref_heroes: {
    'death:undying:1': 'undying',
    'death:sven:9': 'sven',
    'fight:16': 'sven',
  },
};

afterEach(() => {
  cleanup();
  fetchEvidenceMock.mockClear();
});

describe('src/agent/teamAuditShare.ts', () => {
  it('formats crisp trilingual group-chat party cards with match ID, phase spotlights, clocks, and share link', () => {
    const zhCard = formatTeamAuditShareCard(SAMPLE_AUDIT_ZH, { matchId: '9100904020', lang: 'zh' });
    expect(zhCard).toContain('【开黑复盘局】比赛 #9100904020 · 夜魇 (失利 · 42:31)');
    expect(zhCard).toContain('1. 对线期 (0:00–10:00)：不朽尸王 (下路先送一血) [1:20]');
    expect(zhCard).toContain('★ 本段大腿：邪影芳灵');
    expect(zhCard).toContain('2. 中期运营 (10:00–25:00)：全队配合节奏');
    expect(zhCard).toContain('3. 后期关键团 (25:00+)：斯温 (后期双连送) [39:41, 41:57]');
    expect(zhCard).toContain('⚡ 反差剧情：斯温 (对线期 → 后期关键团)');
    expect(zhCard).toContain('https://dota2.ai/r/9100904020?mode=team&side=dire&lang=zh&ref=share');

    const enCard = formatTeamAuditShareCard(SAMPLE_AUDIT_ZH, { matchId: '9100904020', lang: 'en' });
    expect(enCard).toContain('[Party Recap] Match #9100904020 · Dire (Loss · 42:31)');
    expect(enCard).toContain('1. Laning (0:00–10:00): Undying');
    expect(enCard).toContain('Team Rhythm / Draft');
    expect(enCard).toContain('mode=team&side=dire&lang=en&ref=share');

    const ruCard = formatTeamAuditShareCard(SAMPLE_AUDIT_ZH, { matchId: '9100904020', lang: 'ru' });
    expect(ruCard).toContain('[Командный разбор] Матч #9100904020 · Силы Тьмы (Поражение · 42:31)');
    expect(ruCard).toContain('mode=team&side=dire&lang=ru&ref=share');

    expect(teamAuditShareUrl('9100904020', { side: 'radiant', lang: 'en', tone: 'objective' })).toBe(
      'https://dota2.ai/r/9100904020?mode=team&side=radiant&lang=en&tone=objective&ref=share',
    );
    expect(teamAuditShareUrl('9100904020', { side: 'dire', lang: 'zh', tone: 'spicy', model: 'deepseek-reasoner' })).toBe(
      'https://dota2.ai/r/9100904020?mode=team&side=dire&lang=zh&model=deepseek-reasoner&ref=share',
    );
    // Host-local dsh.* model IDs are stripped from external share URLs
    expect(teamAuditShareUrl('9100904020', { side: 'dire', lang: 'zh', tone: 'spicy', model: 'dsh.host-local' })).toBe(
      'https://dota2.ai/r/9100904020?mode=team&side=dire&lang=zh&ref=share',
    );
  });
});

describe('src/agent/TeamAuditView.tsx', () => {
  const readyState: TeamAuditResponse = {
    status: 'ready',
    cached: true,
    audit: SAMPLE_AUDIT_ZH,
    verification: { repaired: false, dropped: 0 },
  };

  it('renders zh phase cards, reversal arc, redeemed badge, team_shared badge, blind spots, and interactive evidence + 2D replay', async () => {
    const onChangeSide = vi.fn();
    const onChangeTone = vi.fn();
    const onOpenEvidence = vi.fn();
    const onJumpMoment = vi.fn();
    const onInspectHero = vi.fn();
    const onSwitchSolo = vi.fn();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    render(
      <TeamAuditView
        matchId="9100904020"
        lang="zh"
        roster={SAMPLE_ROSTER}
        board={null}
        side="loser"
        tone="spicy"
        model="deepseek-reasoner"
        modelConfigured={true}
        state={readyState}
        busy={false}
        error={null}
        onChangeSide={onChangeSide}
        onChangeTone={onChangeTone}
        onRun={vi.fn()}
        onSwitchSolo={onSwitchSolo}
        onInspectHero={onInspectHero}
        onOpenEvidence={onOpenEvidence}
        onJumpMoment={onJumpMoment}
      />,
    );

    expect(screen.getByRole('heading', { name: '开黑复盘局' })).toBeTruthy();
    expect(screen.getByText('对线 / 中期 / 关键团 · 三幕名场面复盘')).toBeTruthy();
    expect(screen.getByText('全队共享缓存')).toBeTruthy();
    expect(screen.getByText('前期稳健 → 后期上头')).toBeTruthy();
    expect(screen.getByText('团队配合 / 阵容节奏')).toBeTruthy();
    expect(screen.getByText('★ 本段稳健大腿')).toBeTruthy();
    expect(screen.getByText('录像不包含战争迷雾与视野信息。')).toBeTruthy();

    // Clicking EvidenceChip calls onOpenEvidence + fetches real trace record via ref_heroes!
    fireEvent.click(screen.getByRole('button', { name: /阵亡 #1/ }));
    expect(onOpenEvidence).toHaveBeenCalledWith('death:undying:1', 'undying');
    expect(fetchEvidenceMock).toHaveBeenCalledWith('9100904020', 'undying', 'zh', 'death:undying:1');
    expect((await screen.findByTestId('mock-evidence-record')).textContent).toBe('record:death:undying:1');

    // Clicking clock chip jumps directly to 2D MomentReplay!
    fireEvent.click(screen.getAllByRole('button', { name: /在 2D 沙盘回放 39:41/ })[0]);
    expect(onJumpMoment).toHaveBeenCalledWith(2381, 'sven', '39:41');
    expect(screen.getByTestId('mock-moment-replay').textContent).toBe('replay:9100904020:sven:2381');

    // Copy share card button copies formatted party card including non-default model param
    fireEvent.click(screen.getByRole('button', { name: '复制群聊花絮卡' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('【开黑复盘局】比赛 #9100904020');
    expect(writeText.mock.calls[0][0]).toContain('model=deepseek-reasoner');

    // Side & tone switchers fire callbacks
    fireEvent.click(screen.getByRole('radio', { name: /天辉/ }));
    expect(onChangeSide).toHaveBeenCalledWith('radiant');
    fireEvent.click(screen.getByRole('radio', { name: '冷静复盘版' }));
    expect(onChangeTone).toHaveBeenCalledWith('objective');
  });

  it('shows a single team limit with a local retry time even when the record is unavailable',()=>{
    const run=vi.fn();
    render(<TeamAuditView matchId="9100904020" lang="zh" roster={SAMPLE_ROSTER} board={null}
      side="loser" tone="spicy" modelConfigured={true} state={{status:'unavailable',reason:'daily_cap'}}
      busy={false} error={{cause:'shared',until:Date.now()+120000}} onChangeSide={vi.fn()}
      onChangeTone={vi.fn()} onRun={run} onSwitchSolo={vi.fn()}/>);
    const alert=screen.getByRole('alert');
    expect(alert.textContent).toContain('今天全站的免费组队复盘名额已用完');
    expect(alert.querySelector('time')).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it('renders en and ru copy cleanly and triggers Run CTA when status is none', () => {
    const onRun = vi.fn();
    const { rerender } = render(
      <TeamAuditView
        matchId="9100904020"
        lang="en"
        roster={SAMPLE_ROSTER}
        board={null}
        side="loser"
        tone="spicy"
        modelConfigured={true}
        state={{ status: 'none', side: 'dire', won: false, tone: 'spicy', lang: 'en' }}
        busy={false}
        error={null}
        onChangeSide={vi.fn()}
        onChangeTone={vi.fn()}
        onRun={onRun}
        onSwitchSolo={vi.fn()}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Party Match Recap' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run 3-Phase Party Recap' }));
    expect(onRun).toHaveBeenCalledWith(false);

    rerender(
      <TeamAuditView
        matchId="9100904020"
        lang="ru"
        roster={SAMPLE_ROSTER}
        board={null}
        side="loser"
        tone="objective"
        modelConfigured={true}
        state={{ status: 'none', side: 'dire', won: false, tone: 'objective', lang: 'ru' }}
        busy={false}
        error={null}
        onChangeSide={vi.fn()}
        onChangeTone={vi.fn()}
        onRun={onRun}
        onSwitchSolo={vi.fn()}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Командный разбор' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Запустить командный разбор' })).toBeTruthy();
  });

  it('shows a selectable manual copy fallback without false success when clipboard access fails or is absent', async () => {
    // 1. Clipboard writeText rejects
    const writeText = vi.fn(async () => { throw new Error('NotAllowedError'); });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const { unmount } = render(
      <TeamAuditView
        matchId="9100904020"
        lang="zh"
        roster={SAMPLE_ROSTER}
        board={null}
        side="loser"
        tone="spicy"
        model="deepseek-reasoner"
        modelConfigured={true}
        state={readyState}
        busy={false}
        error={null}
        onChangeSide={vi.fn()}
        onChangeTone={vi.fn()}
        onRun={vi.fn()}
        onSwitchSolo={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '复制群聊花絮卡' }));
    const box = await screen.findByLabelText('剪贴板不可用，请手动复制这份群聊花絮卡：') as HTMLTextAreaElement;
    expect(box.readOnly).toBe(true);
    expect(box.value).toContain('【开黑复盘局】比赛 #9100904020');
    expect(box.value).toContain('model=deepseek-reasoner');
    // Must NOT falsely show "Copied" label
    expect(screen.queryByRole('button', { name: '已复制，快发群里' })).toBeNull();
    expect(screen.getByRole('button', { name: '复制群聊花絮卡' })).toBeTruthy();

    // Closing the manual box hides it cleanly
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByLabelText('剪贴板不可用，请手动复制这份群聊花絮卡：')).toBeNull();
    unmount();

    // 2. navigator.clipboard is undefined (restricted browser / HTTP context)
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    render(
      <TeamAuditView
        matchId="9100904020"
        lang="en"
        roster={SAMPLE_ROSTER}
        board={null}
        side="loser"
        tone="spicy"
        modelConfigured={true}
        state={readyState}
        busy={false}
        error={null}
        onChangeSide={vi.fn()}
        onChangeTone={vi.fn()}
        onRun={vi.fn()}
        onSwitchSolo={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy Party Card' }));
    const enBox = await screen.findByLabelText('Clipboard unavailable — copy this party recap card:') as HTMLTextAreaElement;
    expect(enBox.value).toContain('[Party Recap] Match #9100904020');
    expect(screen.queryByRole('button', { name: 'Copied for chat!' })).toBeNull();
  });

  it('#711: renders Solo review CTA and optional could_improve evidence on redeemed heroes across all 4 languages', async () => {
    const auditWithImprove: TeamAuditReport = {
      ...SAMPLE_AUDIT_ZH,
      ref_heroes: {
        ...SAMPLE_AUDIT_ZH.ref_heroes,
        'macro:sven:ld:1': 'sven',
      },
      phases: SAMPLE_AUDIT_ZH.phases.map((p, idx) => (idx === 0
        ? {
            ...p,
            redeemed: [
              {
                hero: 'sven',
                position: 1,
                note: 'Sven farmed cleanly early.',
                could_improve: {
                  refs: ['macro:sven:ld:1'],
                  clock: '39:41',
                  fact: '39:41 late death had buyback gold available.',
                },
              },
            ],
          }
        : p)),
    };
    const cases: Array<{ lang: 'en' | 'zh' | 'ru' | 'es'; soloCta: string; improveLabel: string }> = [
      { lang: 'en', soloCta: 'Solo review →', improveLabel: 'One spot to tighten' },
      { lang: 'zh', soloCta: '看个人复盘 →', improveLabel: '可优化细节' },
      { lang: 'ru', soloCta: 'Личный разбор →', improveLabel: 'Что можно улучшить' },
      { lang: 'es', soloCta: 'Análisis individual →', improveLabel: 'Detalle a pulir' },
    ];
    for (const c of cases) {
      const onInspectHero = vi.fn();
      const onOpenEvidence = vi.fn();
      const { unmount } = render(
        <TeamAuditView
          matchId="9100904020"
          lang={c.lang}
          roster={SAMPLE_ROSTER}
          board={null}
          side="loser"
          tone="spicy"
          modelConfigured={true}
          state={{ status: 'ready', audit: { ...auditWithImprove, lang: c.lang }, verification: { repaired: false, dropped: 0 } }}
          busy={false}
          error={null}
          onChangeSide={vi.fn()}
          onChangeTone={vi.fn()}
          onRun={vi.fn()}
          onSwitchSolo={vi.fn()}
          onInspectHero={onInspectHero}
          onOpenEvidence={onOpenEvidence}
        />,
      );
      expect(screen.getByText(c.improveLabel)).toBeTruthy();
      const redeemedBlock = document.querySelector('.ag-ta-redeemed')!;
      const soloBtn = Array.from(redeemedBlock.querySelectorAll('button')).find((b) => b.textContent?.trim() === c.soloCta);
      expect(soloBtn).toBeTruthy();
      fireEvent.click(soloBtn!);
      expect(onInspectHero).toHaveBeenCalledWith('sven');

      // Expandable evidence chip inside redeemed.could_improve loads record cleanly.
      const refBtn = redeemedBlock.querySelector('.ag-ta-ref-chip') as HTMLButtonElement;
      expect(refBtn).toBeTruthy();
      fireEvent.click(refBtn);
      expect(onOpenEvidence).toHaveBeenCalledWith('macro:sven:ld:1', 'sven');
      expect((await screen.findByTestId('mock-evidence-record')).textContent).toBe('record:macro:sven:ld:1');
      unmount();
    }
  });
});
