import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MIDWAY_TRACE_SCHEMA,
  createMidwayTraceBuilder,
  isMidwayTrace,
  midwayBossAudit,
  midwayDeathAudit,
  midwayTeamAudit,
} from '../../packages/review-engine/src/trace/index.js';
import { buildTraceFromExtract, traceIsOutdated } from '../../lib/agent/traceBuild.js';
import { createTracePipeline, parseLocalDemFile } from '../../lib/agent/tracePipeline.js';
import { createFileStore, createTraceStore } from '../../lib/agent/stores.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import {
  humanizeMidwayAbility,
  humanizeMidwayUnit,
  projectMidwayTrace,
  runMidwayTool,
  stripToolEvidence,
} from '../../lib/agent/midway/tools.js';
import { verifyMidwayReply } from '../../lib/agent/midway/verify.js';
import { catalog, kit } from '../../lib/agent/midway/data.js';
import { createDshTracePipeline, normalizeTraceGzip } from '../../packages/dsh/src/traceSource.js';

const tempDirs: string[] = [];
function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'dota2ai-midway-trace-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function sampleMidwayJSONL(matchId = 9149999001) {
  return [
    {
      type: 'meta',
      schema: 'dota2.ai/midway-extract@1',
      match_id: matchId,
      game_mode: 19,
      game_winner: 2,
      difficulty: 5,
      cogliacci_ability_level: 5,
      cogliacci_ability_count: 9,
      game_start_source: 'combatlog_game_state_5',
      game_start_time: 100,
      playback_time: 2350,
      heroes: [
        { slot: 0, hero: 'sniper', hero_unit: 'npc_dota_hero_sniper' },
        { slot: 1, hero: 'gyrocopter', hero_unit: 'npc_dota_hero_gyrocopter' },
        { slot: 2, hero: 'snapfire', hero_unit: 'npc_dota_hero_snapfire' },
        { slot: 3, hero: 'legion_commander', hero_unit: 'npc_dota_hero_legion_commander' },
      ],
      affix_manager_seen: true,
      warnings: [],
    },
    {
      type: 'boss_contact',
      boss: 'sven',
      boss_unit: 'npc_dota_sven_automaton',
      t: 1280,
      tick: 41400,
      heroes: [
        {
          slot: 0,
          hero: 'sniper',
          hp: 2100,
          max_hp: 2400,
          level: 19,
          items: [
            {
              slot: 0,
              key: 'ultimate_scepter',
              sockets: [
                { entity: 'item_dark_carnival_affix_eldritch_move_speed', key: 'eldritch_move_speed', rank: 3, penalty: 13008 },
                null,
              ],
            },
            { slot: 1, key: 'black_king_bar', sockets: null },
          ],
        },
      ],
    },
    {
      type: 'boss_window',
      boss: 'sven',
      boss_unit: 'npc_dota_sven_automaton',
      first_damage_t: 1280,
      last_damage_t: 1370,
      deaths_t: [1370],
      death_t: 1370,
      killed: true,
    },
    {
      type: 'boss_contact',
      boss: 'cogliacci',
      boss_unit: 'npc_dota_boss_cogliacci',
      t: 2100,
      tick: 66000,
      heroes: [
        { slot: 0, hero: 'sniper', hp: 2800, max_hp: 2800, level: 25, items: [{ slot: 0, key: 'hurricane_pike', sockets: [] }] },
      ],
    },
    {
      type: 'boss_window',
      boss: 'cogliacci',
      boss_unit: 'npc_dota_boss_cogliacci',
      first_damage_t: 2100,
      last_damage_t: 2290,
      deaths_t: [2290],
      death_t: 2290,
      killed: true,
    },
    { type: 'relic', key: 'training_scope', entity_id: '10:1', t: 22, owner_slot: 0, owner_hero: 'sniper', attributable: true },
    { type: 'relic', key: 'dragon_shells', entity_id: '11:1', t: 25, owner_slot: null, owner_hero: null, attributable: false },
  ];
}

function sampleEventsJSONL() {
  return [
    { t: 1280.2, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_hero_sniper', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_sven_automaton', inflictor: 'sniper_assassinate', value: 18500, damage_type: 2 },
    { t: 1320.0, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_sven_automaton', target: 'npc_dota_hero_sniper', target_hero: true, target_illusion: false, inflictor: 'sven_automaton_cleave_wave', value: 2350, damage_type: 1 },
    { t: 1320.1, type: 'DOTA_COMBATLOG_DEATH', attacker: 'npc_dota_sven_automaton', target: 'npc_dota_hero_sniper', target_hero: true, target_illusion: false, inflictor: 'sven_automaton_cleave_wave' },
    { t: 1345.0, type: 'DOTA_COMBATLOG_ITEM', attacker: 'npc_dota_hero_sniper', attacker_hero: true, attacker_illusion: false, inflictor: 'item_force_staff' },
    { t: 2110.0, type: 'DOTA_COMBATLOG_ABILITY', attacker: 'npc_dota_hero_sniper', attacker_hero: true, attacker_illusion: false, inflictor: 'sniper_take_aim' },
    { t: 2140.0, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_hero_sniper', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_cogliacci_summon_box', value: 4200 },
    { t: 2180.0, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_hero_sniper', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_cogliacci_box_clown', value: 1950 },
  ];
}

function sampleStatesJSONL() {
  return [
    {
      t: 1319.5,
      hero: 'sniper',
      entity_kind: 'real_hero',
      hp: 2100,
      max_hp: 2400,
      controls: { stunned: false, silenced: false },
      items: [
        { slot: 1, name: 'item_black_king_bar', cooldown: 0 },
        { slot: 2, name: 'item_force_staff', cooldown: 12.5 },
      ],
    },
  ];
}

describe('Midway live .dem replay trace pipeline', () => {
  it('builds dota2.ai/midway-trace@1 with verified difficulty, sockets, physical Sven wave, and ready-unused saves', () => {
    const builder = createMidwayTraceBuilder();
    for (const r of sampleMidwayJSONL()) builder.addMidwayRow(r);
    for (const e of sampleEventsJSONL()) builder.addEvent(e);
    for (const s of sampleStatesJSONL()) builder.addState(s);
    const trace = builder.finish();

    expect(isMidwayTrace(trace)).toBe(true);
    expect(trace.schema).toBe(MIDWAY_TRACE_SCHEMA);
    expect(trace.difficulty).toBe(5);
    expect(trace.difficulty_label).toBe('N5');
    expect(trace.win).toBe(true);
    expect(trace.duration_sec).toBe(2290);

    const bossAudit = midwayBossAudit(trace, { hero: 'sniper', boss: 'sven' })!;
    expect(bossAudit.verified_difficulty).toBe('N5');
    expect(bossAudit.boss_fights).toHaveLength(1);
    const sven = bossAudit.boss_fights[0];
    expect(sven.damage_dealt_total).toBe(18500);
    expect(sven.damage_taken_by_source?.[0]).toEqual({
      source: 'sven_automaton_cleave_wave',
      amount: 2350,
      damage_types: ['physical'],
    });
    expect(sven.defensive_uses).toEqual([{ time: 1345, item: 'force_staff' }]);
    expect(sven.items?.[0].sockets?.[0]?.penalty).toBe(13008);
    expect(sven.items?.[0].sockets?.[1]).toBeNull();
    expect(sven.items?.[1].sockets).toBeNull();

    const deathAudit = midwayDeathAudit(trace, { hero: 'sniper', boss: 'sven' })!;
    expect(deathAudit.total_deaths).toBe(1);
    expect(deathAudit.deaths_with_ready_unused_save).toBe(1);
    expect(deathAudit.deaths[0].fatal_ability).toBe('sven_automaton_cleave_wave');
    expect(deathAudit.deaths[0].damage_type).toBe('physical');
    expect(deathAudit.deaths[0].ready_defensive_items).toEqual(['black_king_bar']);
    expect(deathAudit.deaths[0].pre_death_hp).toBe(2100);

    const cogAudit = midwayBossAudit(trace, { hero: 'sniper', boss: 'cogliacci' })!;
    expect(cogAudit.boss_fights[0].box_damage).toBe(4200);
    expect(cogAudit.boss_fights[0].clown_damage).toBe(1950);
    expect(cogAudit.boss_fights[0].opening_casts).toEqual([{ time: 2110, ability: 'sniper_take_aim' }]);
  });

  it('keeps missing states, missing affix manager, and unattributable relics strictly null/unknown (never false or 0)', () => {
    const builder = createMidwayTraceBuilder();
    const rows = sampleMidwayJSONL();
    rows[0].difficulty = null as any;
    rows[0].affix_manager_seen = false;
    for (const r of rows) builder.addMidwayRow(r);
    for (const e of sampleEventsJSONL()) builder.addEvent(e);
    // Deliberately omit states.jsonl!
    const trace = builder.finish();

    expect(trace.difficulty).toBeNull();
    expect(trace.difficulty_label).toBeNull();
    const deathAudit = midwayDeathAudit(trace, { hero: 'sniper' })!;
    expect(deathAudit.total_deaths).toBe(1);
    expect(deathAudit.deaths[0].ready_defensive_items).toBeNull();
    expect(deathAudit.deaths[0].pre_death_hp).toBeNull();
    expect(deathAudit.deaths_with_ready_unused_save).toBeNull();
    expect(deathAudit.gaps).toContain('some_deaths_lack_pre_death_state_sample_ready_saves_unknown');

    const proj = projectMidwayTrace(trace, 'sniper', 'en')!;
    expect(proj.relics).toHaveLength(1);
    expect(proj.relics[0].key).toBe('training_scope');
    expect(proj.unattributable_relics_count).toBe(1);
    expect(proj.gaps).toContain('affix_manager_not_observed_sockets_unknown');
    expect(proj.gaps).toContain('difficulty_not_in_replay_rules');
  });

  it('preserves null readiness and explicit gap when nearby state lacks items or defensive cooldowns', () => {
    for (const badState of [
      { t: 1319.5, hero: 'sniper', entity_kind: 'real_hero', hp: 2100, max_hp: 2400 }, // missing items
      { t: 1319.5, hero: 'sniper', entity_kind: 'real_hero', hp: 2100, max_hp: 2400, items: [{ slot: 1, name: 'item_black_king_bar', cooldown: null }] }, // missing cooldown
    ]) {
      const builder = createMidwayTraceBuilder();
      for (const r of sampleMidwayJSONL()) builder.addMidwayRow(r);
      for (const e of sampleEventsJSONL()) builder.addEvent(e);
      builder.addState(badState);
      const trace = builder.finish();
      const audit = midwayDeathAudit(trace, { hero: 'sniper', boss: 'sven' })!;
      expect(audit.total_deaths).toBe(1);
      expect(audit.deaths[0].ready_defensive_items).toBeNull();
      expect(audit.deaths_with_ready_unused_save).toBeNull();
      expect(audit.gaps).toContain('some_deaths_lack_complete_item_cooldown_telemetry');
    }
  });

  it('normalizes live ability damage sources into catalog IDs + localized labels with safe fallback', () => {
    const builder = createMidwayTraceBuilder();
    for (const r of sampleMidwayJSONL()) builder.addMidwayRow(r);
    for (const e of sampleEventsJSONL()) builder.addEvent(e);
    builder.addEvent({
      t: 1285,
      type: 'DOTA_COMBATLOG_DAMAGE',
      attacker: 'npc_dota_hero_sniper',
      attacker_hero: true,
      attacker_illusion: false,
      target: 'npc_dota_sven_automaton',
      inflictor: 'custom_uncataloged_blast',
      value: 4200,
    });
    const trace = builder.finish();
    const projZh = projectMidwayTrace(trace, 'sniper', 'zh')!;
    const svenDmg = projZh.battles[0].damage!;
    expect(svenDmg[0].source).toMatch(/^a-\d+$/);
    expect(svenDmg[0].label).toBe('暗杀');
    expect(kit.target(svenDmg[0].source, 'zh')).toBe('暗杀');
    expect(svenDmg[0].amount).toBe(18500);
    expect(svenDmg[1]).toEqual({ source: null, label: 'custom uncataloged blast', amount: 4200 });
  });

  it('accepts 4-hero Midway traces in parseLocalDemFile and createTracePipeline and attaches them in midway.answer', async () => {
    const workDir = makeTempDir();
    const demPath = join(workDir, '9149999004.dem');
    writeFileSync(demPath, Buffer.concat([Buffer.from('PBDEMS2\x00'), Buffer.alloc(2048)]));
    const storeDir = makeTempDir();
    const store = createTraceStore(createFileStore(storeDir));

    const writeFakeExtract = async (_bin: string, argv: string[]) => {
      const outDir = argv[1];
      const traceDir = join(outDir, 'trace');
      mkdirSync(traceDir, { recursive: true });
      writeFileSync(join(traceDir, 'midway.jsonl'), sampleMidwayJSONL(9149999004).map((r) => JSON.stringify(r)).join('\n') + '\n');
      writeFileSync(join(traceDir, 'events.jsonl'), sampleEventsJSONL().map((r) => JSON.stringify(r)).join('\n') + '\n');
      writeFileSync(join(traceDir, 'states.jsonl'), sampleStatesJSONL().map((r) => JSON.stringify(r)).join('\n') + '\n');
      return { ok: true, match_id: 9149999004, trace_version: 5 };
    };

    const localRes = await parseLocalDemFile({
      matchId: 9149999004,
      demPath,
      extractorBin: '/fake/dota-extract',
      store,
      runExtractorImpl: writeFakeExtract as any,
    });
    expect(localRes.ok).toBe(true);
    const stored = await store.get(9149999004);
    expect(isMidwayTrace(stored)).toBe(true);

    // createTracePipeline path also accepts 4-hero Midway traces.
    const storeDir2 = makeTempDir();
    const store2 = createTraceStore(createFileStore(storeDir2));
    const pipeline = createTracePipeline({
      getMatchDetail: async () => ({ match_id: 9149999004, replay_url: 'http://replay202.valve.net/570/9149999004_12345.dem.bz2' }),
      extractorBin: '/fake/dota-extract',
      store: store2,
      downloadImpl: async (_url: string, dest: string) => {
        writeFileSync(dest, Buffer.concat([Buffer.from('PBDEMS2\x00'), Buffer.alloc(2048)]));
        return { bytes: 2056, edges: [] };
      },
      runExtractorImpl: writeFakeExtract as any,
    });
    const pipeRes = await pipeline.run(9149999004);
    expect(pipeRes.ok).toBe(true);
    expect(isMidwayTrace(await store2.get(9149999004))).toBe(true);

    // Rejects a 3-hero malformed Midway trace in parseLocalDemFile.
    const badRes = await parseLocalDemFile({
      matchId: 9149999004,
      demPath,
      extractorBin: '/fake/dota-extract',
      store: store2,
      runExtractorImpl: writeFakeExtract as any,
      buildImpl: async () => ({ schema: MIDWAY_TRACE_SCHEMA, match_id: 9149999004, heroes: [{ slot: 0, hero: 'sniper' }] }) as any,
    });
    expect(badRes).toEqual({ ok: false, reason: 'extract_failed' });

    // End-to-end midway.answer attaches builder-produced trace (checking loaded.heroes) and exposes it to tools.
    let briefSeen = '';
    let turn = 0;
    const midway = createMidwayService({
      getMatchDetail: async () => ({
        match_id: 9149999004,
        start_time: 1796860800,
        duration: 2290,
        game_mode: 19,
        lobby_type: 12,
        radiant_win: true,
        players: [
          { player_slot: 0, hero_id: 35, level: 25, deaths: 1, item_neutral: catalog.activator },
          { player_slot: 1, hero_id: 72, level: 25, deaths: 0, item_neutral: catalog.activator },
          { player_slot: 2, hero_id: 128, level: 25, deaths: 0, item_neutral: catalog.activator },
          { player_slot: 3, hero_id: 104, level: 25, deaths: 0, item_neutral: catalog.activator },
        ],
      }),
      live: false,
      readTrace: async (id) => store.get(id),
    });
    const parsedBody = midway.parse({
      mode: 'review',
      hero: 'sniper',
      lang: 'zh',
      run: { id: '9149999004', stage: 'second', boss: 'sven', notes: '' },
      question: '我斯温那波为什么死的？',
    });
    const out: any = await midway.answer({
      body: parsedBody,
      complete: async ({ messages }: any) => {
        turn += 1;
        if (turn === 1) {
          briefSeen = String(messages.find((m: any) => m.role === 'user')?.content ?? '');
          return {
            text: '',
            toolCalls: [{ id: 'c1', name: 'pve_replay_death_audit', args: { boss: 'sven' } }],
            usage: { input: 100, output: 20 },
          };
        }
        return {
          text: '本场录像核实为 N5，你在 22:00 斯温战阵亡前黑皇杖已经转好未开启，建议提前交出。',
          toolCalls: [],
          usage: { input: 200, output: 40 },
        };
      },
    });
    expect(briefSeen).toContain('"has_live_replay_trace":true');
    expect(out.status).toBe('ok');
    expect(out.tool_calls.map((t: any) => t.name)).toContain('pve_replay_death_audit');
  });

  it('auto-detects trace/midway.jsonl in buildTraceFromExtract and round-trips through createTraceStore while keeping PvP blocked', async () => {
    const extractDir = makeTempDir();
    const traceDir = join(extractDir, 'trace');
    mkdirSync(traceDir, { recursive: true });
    writeFileSync(join(traceDir, 'midway.jsonl'), sampleMidwayJSONL(9149999002).map((r) => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(join(traceDir, 'events.jsonl'), sampleEventsJSONL().map((r) => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(join(traceDir, 'states.jsonl'), sampleStatesJSONL().map((r) => JSON.stringify(r)).join('\n') + '\n');

    const built = await buildTraceFromExtract(extractDir);
    expect(isMidwayTrace(built)).toBe(true);
    expect(built.match_id).toBe(9149999002);
    expect(traceIsOutdated(built)).toBe(false);

    const storeDir = makeTempDir();
    const traceStore = createTraceStore(createFileStore(storeDir));
    await traceStore.put(9149999002, gzipSync(Buffer.from(JSON.stringify(built))));
    const loaded = await traceStore.get(9149999002);
    expect(isMidwayTrace(loaded)).toBe(true);
    expect(loaded?.difficulty_label).toBe('N5');
    // Mismatched match_id in blob is rejected
    await traceStore.put(9149999003, gzipSync(Buffer.from(JSON.stringify(built))));
    expect(await traceStore.get(9149999003)).toBeNull();

    // Agent service keeps PvP /r/:id blocked even when a Midway trace exists in the store!
    const agent = createAgentService({
      traces: traceStore,
      docs: null,
      getMatchDetail: async () => null,
    });
    const avail: any = await agent.availability(9149999002);
    expect(avail.review_supported).toBe(false);
    expect(avail.unsupported_reason).toBe('pve_not_supported');
    expect(avail.midway_match_id).toBe('9149999002');
    expect(avail.midway_players).toHaveLength(4);
    expect(await agent.readMidwayTrace(9149999002)).not.toBeNull();

    // Midway service exposes trace summary & privacy-safe AI tools (no visitor match_id leaked to LLM!)
    const prepareSpy = vi.fn(async () => ({ status: 'running', stage: 'locating' }));
    const midway = createMidwayService({
      getMatchDetail: async () => null,
      live: false,
      readTrace: agent.readMidwayTrace,
      traceState: agent.midwayTraceState,
      prepareTrace: prepareSpy,
    });
    const summaryRes = await midway.readTraceSummary('9149999002', 'sniper', 'zh');
    expect(summaryRes.data?.status).toBe('ready');
    expect(summaryRes.data?.trace?.difficulty_label).toBe('N5');
    expect(summaryRes.data?.trace?.battles[0].boss).toBe('sven');
    expect(summaryRes.data?.trace?.deaths?.deaths_with_ready_unused_save).toBe(1);

    const body = { mode: 'review', hero: 'sniper', lang: 'zh', run: { id: '9149999002', stage: 'second', boss: 'sven', notes: '' } };
    for (const tool of ['pve_run_inspection', 'pve_replay_boss_audit', 'pve_replay_death_audit']) {
      const visible = stripToolEvidence(runMidwayTool(tool, { boss: 'sven' }, { body, trace: loaded }));
      expect(JSON.stringify(visible)).not.toContain('9149999002');
    }
  });

  it('rejects N5 difficulty confirmation in verifyMidwayReply when replay verifies N1-N4', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999010)) {
      b.addMidwayRow(row.type === 'meta' ? { ...row, difficulty: 1 } : row);
    }
    for (const row of sampleEventsJSONL()) b.addEvent(row);
    const n1Trace = b.finish();
    expect(n1Trace.difficulty).toBe(1);
    expect(n1Trace.difficulty_label).toBe('N1');

    const body = { mode: 'review', hero: 'sniper', lang: 'zh', run: { id: '9149999010', stage: 'second', boss: 'sven', notes: '' } };
    const toolOut = stripToolEvidence(runMidwayTool('pve_run_inspection', {}, { body, trace: n1Trace }));
    expect(toolOut.live_replay_trace?.difficulty_verified).toBe('N1');

    const bad = verifyMidwayReply('公开记录确认这局是 N5。', {
      sources: [toolOut],
      body,
      trace: n1Trace,
      transcript: [{ name: 'pve_run_inspection' }],
      lang: 'zh',
    });
    expect(bad.ok).toBe(false);
    expect(bad.problems.some((p) => p.text === 'unverified_n5_difficulty_claim')).toBe(true);

    const n5Builder = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999011)) n5Builder.addMidwayRow(row);
    for (const row of sampleEventsJSONL()) n5Builder.addEvent(row);
    const n5Trace = n5Builder.finish();
    const n5ToolOut = stripToolEvidence(runMidwayTool('pve_run_inspection', {}, { body, trace: n5Trace }));
    const ok = verifyMidwayReply('录像确认这局是 N5。', {
      sources: [n5ToolOut],
      body,
      trace: n5Trace,
      transcript: [{ name: 'pve_run_inspection' }],
      lang: 'zh',
    });
    expect(ok.ok).toBe(true);
  });

  it('recognizes Dark Carnival dc_force_boots in pre-death readiness and defensive item activations', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999012)) b.addMidwayRow(row);
    b.addEvent({
      t: 1300,
      type: 'DOTA_COMBATLOG_ITEM',
      attacker: 'npc_dota_hero_sniper',
      attacker_hero: true,
      attacker_illusion: false,
      inflictor: 'item_dc_force_boots',
    });
    b.addEvent({
      t: 1319.8,
      type: 'DOTA_COMBATLOG_DAMAGE',
      attacker: 'npc_dota_sven_automaton',
      attacker_hero: false,
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_great_cleave',
      value: 2600,
      damage_type: 1,
    });
    b.addEvent({
      t: 1320.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_sven_automaton',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_great_cleave',
    });
    b.addState({
      t: 1319.5,
      hero: 'npc_dota_hero_sniper',
      entity_kind: 'real_hero',
      hp: 2100,
      max_hp: 2500,
      controls: { stunned: false, silenced: false },
      items: [{ slot: 2, name: 'item_dc_force_boots', cooldown: 0 }],
    });
    const trace = b.finish();
    const bossAudit = midwayBossAudit(trace, { hero: 'sniper', boss: 'sven' });
    expect(bossAudit?.boss_fights[0].defensive_uses).toEqual([{ time: 1300, item: 'dc_force_boots' }]);

    const deathAudit = midwayDeathAudit(trace, { hero: 'sniper', boss: 'sven' });
    expect(deathAudit?.deaths_with_ready_unused_save).toBe(1);
    expect(deathAudit?.deaths?.[0].ready_defensive_items).toEqual(['dc_force_boots']);
  });

  it('rejects incomplete Midway extracts missing events.jsonl and preserves unknown death counts when combat events are absent', async () => {
    const extractDir = makeTempDir();
    const traceDir = join(extractDir, 'trace');
    mkdirSync(traceDir, { recursive: true });
    writeFileSync(join(traceDir, 'midway.jsonl'), sampleMidwayJSONL(9149999013).map((r) => JSON.stringify(r)).join('\n') + '\n');
    await expect(buildTraceFromExtract(extractDir)).rejects.toThrow();

    // Direct builder without any combat events also preserves unknown (null) death counts, never 0.
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999013)) b.addMidwayRow(row);
    const trace = b.finish();
    expect(trace.has_combat_events).toBe(false);
    expect(trace.deaths).toBeNull();

    const deathAudit = midwayDeathAudit(trace, { hero: 'sniper' });
    expect(deathAudit?.total_deaths).toBeNull();
    expect(deathAudit?.deaths).toBeNull();
    expect(deathAudit?.gaps).toContain('combat_events_missing_deaths_unknown');

    const bossAudit = midwayBossAudit(trace, { hero: 'sniper', boss: 'sven' });
    expect(bossAudit?.boss_fights[0].deaths_in_fight).toBeNull();
    expect(bossAudit?.gaps).toContain('combat_events_missing_damage_and_deaths_unknown');

    const projected = projectMidwayTrace(trace, 'sniper', 'zh');
    expect(projected?.deaths).toBeNull();
    expect(projected?.gaps).toContain('combat_events_missing_deaths_unknown');

    const body = { mode: 'review', hero: 'sniper', lang: 'zh', run: { id: '9149999013', stage: 'second', boss: 'sven', notes: '' } };
    const toolOut = stripToolEvidence(runMidwayTool('pve_replay_death_audit', { boss: 'sven' }, { body, trace }));
    expect(toolOut.total_deaths).toBeNull();
    expect(toolOut.deaths).toBeNull();
    expect(toolOut.gaps).toContain('combat_events_missing_deaths_unknown');
  });

  it('adapts DSH hosted trace pipeline and normalizeTraceGzip for Midway traces', async () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999014)) b.addMidwayRow(row);
    for (const row of sampleEventsJSONL()) b.addEvent(row);
    const built = b.finish();
    const gz = gzipSync(Buffer.from(JSON.stringify(built)));

    // PvP default rejects Midway schema; allowMidway accepts it.
    expect(() => normalizeTraceGzip(gz, '9149999014')).toThrow('invalid_trace');
    expect(normalizeTraceGzip(gz, '9149999014', { allowMidway: true })).toBeInstanceOf(Buffer);

    const storeDir = makeTempDir();
    const traceStore = createTraceStore(createFileStore(storeDir));
    const seenUrls: string[] = [];
    let pollCount = 0;
    const fetchImpl = async (url: string, init?: any) => {
      seenUrls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/api/pve/matches/9149999014/trace')) {
        pollCount += 1;
        if (pollCount === 1) {
          return new Response(JSON.stringify({ status: 'none', can_parse: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: 'ready', can_parse: true }), { status: 200 });
      }
      if (url.endsWith('/api/pve/matches/9149999014/prepare') && init?.method === 'POST') {
        return new Response(JSON.stringify({ status: 'running', stage: 'downloading' }), { status: 200 });
      }
      if (url.endsWith('/api/agent/9149999014/trace')) {
        return new Response(gz, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    };

    const hosted = createDshTracePipeline({
      apiBase: 'https://dota2.ai',
      fetchImpl: fetchImpl as any,
      traceStore,
      getMatchDetail: undefined,
      workRoot: undefined,
      pollIntervalMs: 1,
    });
    const agent = createAgentService({
      traces: traceStore,
      docs: null,
      pipeline: hosted,
      getMatchDetail: async () => null,
    });
    const prep = await agent.prepareMidway('9149999014');
    expect(prep.status).toBe('running');
    await agent.waitForParse('9149999014');

    expect(seenUrls).toEqual([
      'GET https://dota2.ai/api/pve/matches/9149999014/trace',
      'POST https://dota2.ai/api/pve/matches/9149999014/prepare',
      'GET https://dota2.ai/api/pve/matches/9149999014/trace',
      'GET https://dota2.ai/api/agent/9149999014/trace',
    ]);
    const stored = await agent.readMidwayTrace('9149999014');
    expect(isMidwayTrace(stored)).toBe(true);
    expect(stored?.difficulty_label).toBe('N5');
  });

  it('excludes defensive items activated between the pre-death state sample and death from ready-unused saves', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999015)) b.addMidwayRow(row);
    b.addState({
      t: 9.5,
      hero: 'npc_dota_hero_sniper',
      entity_kind: 'real_hero',
      hp: 2000,
      max_hp: 2400,
      controls: { stunned: false, silenced: false },
      items: [{ slot: 0, name: 'item_black_king_bar', cooldown: 0 }],
    });
    b.addEvent({
      t: 9.8,
      type: 'DOTA_COMBATLOG_ITEM',
      attacker: 'npc_dota_hero_sniper',
      attacker_hero: true,
      attacker_illusion: false,
      inflictor: 'item_black_king_bar',
    });
    b.addEvent({
      t: 10.0,
      type: 'DOTA_COMBATLOG_DAMAGE',
      attacker: 'npc_dota_sven_automaton',
      attacker_hero: false,
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_great_cleave',
      value: 2500,
      damage_type: 1,
    });
    b.addEvent({
      t: 10.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_sven_automaton',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_great_cleave',
    });
    const trace = b.finish();
    const audit = midwayDeathAudit(trace, { hero: 'sniper' });
    expect(audit?.total_deaths).toBe(1);
    expect(audit?.deaths?.[0].ready_defensive_items).toEqual([]);
    expect(audit?.deaths_with_ready_unused_save).toBe(0);
  });

  it('correlates lethal damage strictly by proximity, killer, and inflictor instead of misattributing earlier hits', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999016)) b.addMidwayRow(row);
    // Unrelated 30-point magical hit from Sven 4s before death
    b.addEvent({
      t: 6.0,
      type: 'DOTA_COMBATLOG_DAMAGE',
      attacker: 'npc_dota_sven_automaton',
      attacker_hero: false,
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_storm_bolt',
      value: 30,
      damage_type: 2,
    });
    // Death at 10.0s attributed to a different Cogliacci ability, with no matching damage event
    b.addEvent({
      t: 10.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_boss_cogliacci',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'cogliacci_wheel',
    });
    // Second death with no inflictor and only a 3s-old Sven hit
    b.addEvent({
      t: 20.0,
      type: 'DOTA_COMBATLOG_DAMAGE',
      attacker: 'npc_dota_sven_automaton',
      attacker_hero: false,
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_storm_bolt',
      value: 50,
      damage_type: 2,
    });
    b.addEvent({
      t: 23.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_sven_automaton',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
    });

    const trace = b.finish();
    const audit = midwayDeathAudit(trace, { hero: 'sniper' });
    expect(audit?.total_deaths).toBe(2);
    expect(audit?.deaths?.[0].fatal_ability).toBe('cogliacci_wheel');
    expect(audit?.deaths?.[0].lethal_damage).toBeNull();
    expect(audit?.deaths?.[0].damage_type).toBeNull();
    expect(audit?.deaths?.[1].fatal_ability).toBeNull();
    expect(audit?.deaths?.[1].lethal_damage).toBeNull();
    expect(audit?.gaps).toContain('some_deaths_lack_correlated_lethal_damage_event');
  });

  it('rejects unresolved language violations after repair in Midway advisor', async () => {
    const { createMidwayAdvisor } = await import('../../lib/agent/midway/advisor.js');
    const advisor = createMidwayAdvisor({ readMatch: async () => ({ error: 'not_found' }) });
    let turn = 0;
    const out = await advisor({
      body: { mode: 'ask', hero: 'sniper', lang: 'zh', question: '狙击手开局选什么纪念品？', history: [] },
      complete: async ({ messages }: any) => {
        const hasTool = messages.some((m: any) => m.role === 'tool');
        if (!hasTool) {
          return {
            text: '',
            toolCalls: [{ id: 'c1', name: 'pve_hero_guide', args: { hero: 'sniper' } }],
            usage: { input: 100, output: 20 },
          };
        }
        turn += 1;
        return {
          text: turn === 1
            ? 'Start with Training Scope and build Maelstrom into Dragon Lance for Sniper.'
            : 'Still answering in English despite the Chinese UI language setting.',
          toolCalls: [],
          usage: { input: 120, output: 30 },
        };
      },
    });
    expect(out.status).toBe('unsupported_answer');
  });

  it('preserves the Midway exemption through Cloud Tasks queued parse delivery while keeping PvP review blocked', async () => {
    const storeDir = makeTempDir();
    const traceStore = createTraceStore(createFileStore(storeDir));
    const docStore = createFileStore(makeTempDir());
    const dispatched: any[] = [];
    const pipelineRunCalls: any[] = [];
    const midwayMatch = {
      match_id: 9149999017,
      start_time: 1797205935,
      game_mode: 19,
      lobby_type: 12,
      human_players: 4,
      duration: 2100,
      radiant_win: true,
      players: [
        { player_slot: 0, hero_id: 35, item_neutral: catalog.activator },
        { player_slot: 1, hero_id: 72, item_neutral: catalog.activator },
        { player_slot: 2, hero_id: 128, item_neutral: catalog.activator },
        { player_slot: 3, hero_id: 104, item_neutral: catalog.activator },
      ],
    };
    const agent = createAgentService({
      traces: traceStore,
      docs: docStore,
      getMatchDetail: async () => midwayMatch,
      dispatch: async (job: any) => { dispatched.push(job); },
      pipeline: {
        async run(id: string | number, opts?: any) {
          pipelineRunCalls.push({ id: String(id), allowMidway: Boolean(opts?.allowMidway) });
          const b = createMidwayTraceBuilder();
          for (const row of sampleMidwayJSONL(Number(id))) b.addMidwayRow(row);
          for (const row of sampleEventsJSONL()) b.addEvent(row);
          await traceStore.put(id, gzipSync(Buffer.from(JSON.stringify(b.finish()))));
          return { ok: true };
        },
      },
    });

    const prep = await agent.prepareMidway('9149999017');
    expect(prep.status).toBe('running');
    expect(dispatched).toEqual([{ kind: 'parse', matchId: '9149999017', allowMidway: true }]);

    // Queued PvP parse (without allowMidway) and queued PvP review are STILL refused.
    const pvpParseRefused = await agent.run({ kind: 'parse', matchId: '9149999017' });
    expect(pvpParseRefused.status).toBe('unsupported_mode');
    const pvpReviewRefused = await agent.run({ kind: 'review', matchId: '9149999017', hero: 'sniper', lang: 'zh' });
    expect(pvpReviewRefused.status).toBe('unsupported_mode');
    expect(pipelineRunCalls).toHaveLength(0);

    // Queued Midway parse honors the exemption and executes the pipeline!
    const ran = await agent.run(dispatched[0]);
    expect(ran.status).toBe('ready');
    expect(pipelineRunCalls).toEqual([{ id: '9149999017', allowMidway: true }]);
    expect(isMidwayTrace(await agent.readMidwayTrace('9149999017'))).toBe(true);
  });

  it('preserves rank: null on rankless sockets in projectMidwayTrace and pve_run_inspection and guards unknown penalty IDs in gem()', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999018)) {
      if (row.type === 'boss_contact') {
        b.addMidwayRow({
          ...row,
          heroes: [
            {
              slot: 0,
              hero: 'sniper',
              hp: 2400,
              max_hp: 2400,
              level: 20,
              items: [
                {
                  slot: 0,
                  key: 'black_king_bar',
                  sockets: [{ id: 12718, key: 'eldritch_move_speed', rank: null, penalty: 999999 }],
                },
              ],
            },
          ],
        });
      } else {
        b.addMidwayRow(row);
      }
    }
    for (const row of sampleEventsJSONL()) b.addEvent(row);
    const trace = b.finish();

    expect(kit.gem(999999, 'en')).toMatchObject({ unknown: true, perk: '#999999' });

    const projected = projectMidwayTrace(trace, 'sniper', 'en');
    const sock = projected?.battles[0].items[0].sockets?.[0];
    expect(sock?.rank).toBeNull();
    expect(sock?.penalty).toBe(999999);

    const body = { mode: 'review', hero: 'sniper', lang: 'en', run: { id: '9149999018', stage: 'second', boss: 'sven', notes: '' } };
    const inspection = stripToolEvidence(runMidwayTool('pve_run_inspection', { boss: 'sven' }, { body, trace }));
    const summary = inspection.live_replay_trace?.boss_fights?.[0]?.equipment_summary ?? '';
    expect(summary).toContain('Black King Bar');
    expect(summary).not.toContain('Common');
  });

  it('enforces shared parseDaily and uploadSignDaily admission on Midway prepare and upload routes', async () => {
    // @ts-expect-error express ships without TypeScript declarations in this repo
    const express = (await import('express')).default;
    const { createServer } = await import('node:http');
    const { createAgentRouter } = await import('../../lib/agent/router.js');
    const { createMidwayRouter } = await import('../../lib/agent/midway/router.js');
    const { createAdvisorChat } = await import('../../lib/agent/advisorHttp.js');

    const exhaustedCap = {
      full: () => true,
      tryConsume: () => ({ ok: false, retryAfterSec: 120 }),
      retryAfterSec: () => 120,
      isAsync: false,
    };
    const midwayMatch = {
      match_id: 9149999019,
      start_time: 1797205935,
      game_mode: 19,
      lobby_type: 12,
      human_players: 4,
      duration: 2100,
      radiant_win: true,
      players: [
        { player_slot: 0, hero_id: 35, item_neutral: catalog.activator },
        { player_slot: 1, hero_id: 72, item_neutral: catalog.activator },
        { player_slot: 2, hero_id: 128, item_neutral: catalog.activator },
        { player_slot: 3, hero_id: 104, item_neutral: catalog.activator },
      ],
    };

    const runSpy = vi.fn(async () => ({ ok: true }));
    const runUploadedSpy = vi.fn(async () => ({ ok: true }));
    const signPutSpy = vi.fn(async () => ({ url: 'https://storage.googleapis.com/signed' }));

    const traceStore = createTraceStore(createFileStore(makeTempDir()));
    const agent = createAgentService({
      traces: traceStore,
      docs: createFileStore(makeTempDir()),
      getMatchDetail: async () => midwayMatch,
      pipeline: { run: runSpy, runUploaded: runUploadedSpy },
      demUpload: {
        bucket: 'test-bucket',
        serviceAccountEmail: 'sa@test.iam.gserviceaccount.com',
        signPutUrl: signPutSpy,
      },
    });
    const guard = () => ({ ok: true as const });
    const resolveClientIp = () => '127.0.0.1';
    const agentRouter = createAgentRouter({
      service: agent,
      resolveClientIp,
      guard,
      parseDaily: exhaustedCap as any,
      uploadSignDaily: exhaustedCap as any,
    });
    const midwayRouter = createMidwayRouter({
      chat: createAdvisorChat({ complete: async () => ({ text: '', toolCalls: [] }), guard, resolveClientIp }),
      resolveClientIp,
      guard,
      admitParse: agentRouter.admitParse,
      admitUploadSign: agentRouter.admitUploadSign,
      service: createMidwayService({
        getMatchDetail: async () => midwayMatch,
        live: false,
        readTrace: agent.readMidwayTrace,
        traceState: agent.midwayTraceState,
        prepareTrace: agent.prepareMidway,
        createUploadUrl: agent.createMidwayUploadUrl,
        prepareUploaded: agent.prepareMidwayUploaded,
      }),
    });

    const app = express();
    app.use(express.json());
    app.use(agentRouter);
    app.use(midwayRouter);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const headers = { 'Content-Type': 'application/json' };
      const r1 = await fetch(`${base}/api/pve/matches/9149999019/prepare`, { method: 'POST', headers, body: '{}' });
      expect(r1.status).toBe(503);
      expect((await r1.json()).code).toBe('busy');
      expect(r1.headers.get('retry-after')).toBe('120');

      const r2 = await fetch(`${base}/api/pve/matches/9149999019/upload-url`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ bytes: 200_000 }),
      });
      expect(r2.status).toBe(503);
      expect((await r2.json()).code).toBe('busy');

      const r3 = await fetch(`${base}/api/pve/matches/9149999019/prepare-uploaded`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ upload_key: 'uploads/9149999019/abcdef0123456789abcdef0123456789.dem' }),
      });
      expect(r3.status).toBe(503);
      expect((await r3.json()).code).toBe('busy');

      expect(runSpy).not.toHaveBeenCalled();
      expect(signPutSpy).not.toHaveBeenCalled();
      expect(runUploadedSpy).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('preserves null boss-contact inventories and emits an explicit inventory gap instead of empty arrays', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999020)) {
      if (row.type === 'boss_contact') {
        b.addMidwayRow({
          ...row,
          heroes: [{ slot: 0, hero: 'sniper', hp: 2000, max_hp: 2400, level: 19, items: null }],
        });
      } else {
        b.addMidwayRow(row);
      }
    }
    for (const row of sampleEventsJSONL()) b.addEvent(row);
    const trace = b.finish();

    const bossAudit = midwayBossAudit(trace, { hero: 'sniper', boss: 'sven' });
    expect(bossAudit?.boss_fights[0].items).toBeNull();
    expect(bossAudit?.gaps).toContain('some_boss_contacts_missing_inventory_snapshot');

    const projected = projectMidwayTrace(trace, 'sniper', 'en');
    expect(projected?.battles[0].items).toBeNull();
    expect(projected?.gaps).toContain('some_boss_contacts_missing_inventory_snapshot');

    const body = { mode: 'review', hero: 'sniper', lang: 'en', run: { id: '9149999020', stage: 'second', boss: 'sven', notes: '' } };
    const toolOut = stripToolEvidence(runMidwayTool('pve_replay_boss_audit', { boss: 'sven' }, { body, trace }));
    expect(toolOut.boss_fights[0].items).toBeNull();
    expect(toolOut.gaps).toContain('some_boss_contacts_missing_inventory_snapshot');
  });

  it('excludes dead hero state samples from pre-death state selection', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999021)) b.addMidwayRow(row);
    // Live sample at 9.5s with 800 HP and stunned: true
    b.addState({
      t: 9.5,
      hero: 'npc_dota_hero_sniper',
      entity_kind: 'real_hero',
      life_state: 0,
      hp: 800,
      max_hp: 2400,
      controls: { stunned: true, silenced: false },
      items: [{ slot: 0, name: 'item_black_king_bar', cooldown: 0 }],
    });
    // Corpse sample at 10.0s (life_state: 2, hp: 0, stunned: false) must be excluded!
    b.addState({
      t: 10.0,
      hero: 'npc_dota_hero_sniper',
      entity_kind: 'real_hero',
      life_state: 2,
      hp: 0,
      max_hp: 2400,
      controls: { stunned: false, silenced: false },
      items: [{ slot: 0, name: 'item_black_king_bar', cooldown: 0 }],
    });
    b.addEvent({
      t: 10.0,
      type: 'DOTA_COMBATLOG_DAMAGE',
      attacker: 'npc_dota_sven_automaton',
      attacker_hero: false,
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_great_cleave',
      value: 1500,
      damage_type: 1,
    });
    b.addEvent({
      t: 10.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_sven_automaton',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_great_cleave',
    });
    // Second death at 50.0s where ONLY a dead sample exists at 50.0s -> must preserve null pre-death state
    b.addState({
      t: 50.0,
      hero: 'npc_dota_hero_sniper',
      entity_kind: 'real_hero',
      life_state: 2,
      hp: 0,
      max_hp: 2400,
      controls: { stunned: false, silenced: false },
      items: [{ slot: 0, name: 'item_black_king_bar', cooldown: 0 }],
    });
    b.addEvent({
      t: 50.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_sven_automaton',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_great_cleave',
    });

    const trace = b.finish();
    const audit = midwayDeathAudit(trace, { hero: 'sniper' });
    expect(audit?.deaths).toHaveLength(2);
    expect(audit?.deaths?.[0].pre_death_hp).toBe(800);
    expect(audit?.deaths?.[0].pre_death_controls).toEqual({ stunned: true, silenced: false });
    expect(audit?.deaths?.[0].state_sample_gap_sec).toBe(0.5);
    expect(audit?.deaths?.[1].pre_death_hp).toBeNull();
    expect(audit?.deaths?.[1].state_sample_gap_sec).toBeNull();
    expect(audit?.gaps).toContain('some_deaths_lack_pre_death_state_sample_ready_saves_unknown');
  });

  it('rejects Russian and Spanish N5 difficulty overclaims against an N1 trace', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999022)) {
      b.addMidwayRow(row.type === 'meta' ? { ...row, difficulty: 1 } : row);
    }
    for (const row of sampleEventsJSONL()) b.addEvent(row);
    const n1Trace = b.finish();
    for (const [lang, reply] of [
      ['ru', 'Запись подтверждает N5.'],
      ['es', 'El registro confirma N5.'],
    ] as const) {
      const body = { mode: 'review', hero: 'sniper', lang, run: { id: '9149999022', stage: 'second', boss: 'sven', notes: '' } };
      const toolOut = stripToolEvidence(runMidwayTool('pve_run_inspection', {}, { body, trace: n1Trace }));
      const check = verifyMidwayReply(reply, {
        sources: [toolOut],
        body,
        trace: n1Trace,
        transcript: [{ name: 'pve_run_inspection' }],
        lang,
      });
      expect(check.ok).toBe(false);
      expect(check.problems.some((p) => p.text === 'unverified_n5_difficulty_claim')).toBe(true);
    }
  });

  it('includes boss-summon deaths in boss-filtered death audits matching deaths_in_fight', () => {
    const b = createMidwayTraceBuilder();
    b.addMidwayRow({
      type: 'meta',
      schema: MIDWAY_TRACE_SCHEMA,
      match_id: 9149999023,
      game_mode: 19,
      game_winner: 3,
      difficulty: 5,
      heroes: [{ slot: 0, hero: 'sniper', hero_unit: 'npc_dota_hero_sniper' }],
      affix_manager_seen: true,
      warnings: [],
    });
    b.addMidwayRow({
      type: 'boss_window',
      boss: 'cogliacci',
      boss_unit: 'npc_dota_boss_cogliacci',
      first_damage_t: 2100,
      last_damage_t: 2250,
      death_t: null,
      deaths_t: [],
      killed: false,
    });
    b.addEvent({
      t: 2180.0,
      type: 'DOTA_COMBATLOG_DAMAGE',
      attacker: 'npc_dota_cogliacci_box_clown',
      attacker_hero: false,
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      value: 1200,
      damage_type: 1,
    });
    b.addEvent({
      t: 2180.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_cogliacci_box_clown',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
    });
    const trace = b.finish();
    const bossAudit = midwayBossAudit(trace, { hero: 'sniper', boss: 'cogliacci' });
    expect(bossAudit?.boss_fights[0].deaths_in_fight).toBe(1);
    const deathAudit = midwayDeathAudit(trace, { hero: 'sniper', boss: 'cogliacci' });
    expect(deathAudit?.total_deaths).toBe(1);
    expect(deathAudit?.deaths?.[0].boss).toBe('cogliacci');
    expect(deathAudit?.deaths?.[0].killer).toBe('npc_dota_cogliacci_box_clown');
  });

  it('preserves run evidence in review mode even when six guide cards are collected before pve_run_inspection', async () => {
    const { createMidwayAdvisor } = await import('../../lib/agent/midway/advisor.js');
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999024)) b.addMidwayRow(row);
    for (const row of sampleEventsJSONL()) b.addEvent(row);
    const trace = b.finish();
    const advisor = createMidwayAdvisor({
      readMatch: async () => ({
        match: {
          id: '9149999024',
          win: false,
          duration: 1410,
          parsed: true,
          difficulty: null,
          players: [
            { hero: 'sniper', level: 20, deaths: 1, spent: 18000 },
            { hero: 'gyrocopter', level: 20, deaths: 0, spent: 18000 },
            { hero: 'snapfire', level: 20, deaths: 0, spent: 18000 },
            { hero: 'legion_commander', level: 20, deaths: 0, spent: 18000 },
          ],
        },
      }),
      readTrace: async () => trace,
    });
    let step = 0;
    const out = await advisor({
      body: { mode: 'review', hero: 'sniper', lang: 'zh', history: [], run: { id: '9149999024', stage: 'second', boss: 'sven', notes: '' }, question: '复盘斯温这波' },
      complete: async () => {
        step += 1;
        if (step === 1) {
          return {
            text: '',
            toolCalls: [
              { id: 'g1', name: 'pve_hero_guide', args: { hero: 'sniper' } },
              { id: 'g2', name: 'pve_hero_guide', args: { hero: 'gyrocopter' } },
              { id: 'g3', name: 'pve_hero_guide', args: { hero: 'snapfire' } },
            ],
            usage: { input: 100, output: 30 },
          };
        }
        if (step === 2) {
          return {
            text: '',
            toolCalls: [{ id: 'r1', name: 'pve_run_inspection', args: { boss: 'sven' } }],
            usage: { input: 120, output: 20 },
          };
        }
        return {
          text: '录像核实为 N5，你在斯温战阵亡 1 次。',
          toolCalls: [],
          usage: { input: 140, output: 30 },
        };
      },
    });
    expect(out.status).toBe('ok');
    expect((out as any).evidence?.some((e: any) => ['match', 'reported', 'community'].includes(e.kind))).toBe(true);
  });

  it('computes 4-hero midwayTeamAudit, pve_replay_team_audit, and preserves strict null + gaps when telemetry is blank', () => {
    const b = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999025)) b.addMidwayRow(row);
    for (const row of sampleEventsJSONL()) b.addEvent(row);
    for (const row of sampleStatesJSONL()) b.addState(row);
    // Give all 4 heroes boss damage on both Sven & Cogliacci so full-team damage totals & share % are complete
    for (const [hero, svenDmg, cogDmg] of [
      ['sniper', 0, 11500],
      ['gyrocopter', 20000, 10000],
      ['snapfire', 10000, 10000],
      ['legion_commander', 10000, 10000],
    ] as const) {
      if (svenDmg > 0) {
        b.addEvent({
          t: 1285, type: 'DOTA_COMBATLOG_DAMAGE', attacker: `npc_dota_hero_${hero}`, attacker_hero: true,
          attacker_illusion: false, target: 'npc_dota_sven_automaton', inflictor: null, value: svenDmg, damage_type: 1,
        });
      }
      b.addEvent({
        t: 2120, type: 'DOTA_COMBATLOG_DAMAGE', attacker: `npc_dota_hero_${hero}`, attacker_hero: true,
        attacker_illusion: false, target: 'npc_dota_boss_cogliacci', inflictor: null, value: cogDmg, damage_type: 1,
      });
    }
    const trace = b.finish();

    const team = midwayTeamAudit(trace)!;
    expect(team.verified_difficulty).toBe('N5');
    expect(team.team_boss_damage_dealt).toBe(100000);
    expect(team.boss_progression).toHaveLength(2);
    expect(team.boss_progression[0].boss).toBe('sven');
    expect(team.boss_progression[0].killed).toBe(true);
    const sniperRow = team.heroes.find((h: any) => h.hero === 'sniper')!;
    expect(sniperRow.total_boss_damage_dealt).toBe(30000);
    expect(sniperRow.boss_damage_share_pct).toBe(30);
    expect(sniperRow.deaths_with_ready_unused_save).toBe(1);
    expect(sniperRow.defensive_activations).toBe(1);
    expect(sniperRow.box_damage).toBe(4200);
    expect(sniperRow.clown_damage).toBe(1950);
    expect(sniperRow.has_defensive_save_at_latest_boss).toBe(true);
    expect(sniperRow.held_defensive_saves_at_latest_boss).toEqual(['hurricane_pike']);

    // Tool #11 pve_replay_team_audit
    const body = { mode: 'review', hero: 'sniper', lang: 'zh', run: { id: '9149999025', stage: 'finale', notes: '' } };
    const toolOut = stripToolEvidence(runMidwayTool('pve_replay_team_audit', {}, { body, trace }));
    expect(toolOut.trace_available).toBe(true);
    expect(toolOut.heroes).toHaveLength(4);
    expect(toolOut.boss_progression[1].boss).toBe('木偶王');

    // No-trace fallback returns strict null fields + explicit gap
    const noTraceOut = stripToolEvidence(runMidwayTool('pve_replay_team_audit', {}, { body, trace: null }));
    expect(noTraceOut.trace_available).toBe(false);
    expect(noTraceOut.heroes).toBeNull();
    expect(noTraceOut.gaps).toContain('live_dem_trace_not_parsed');

    // Blank combat events + missing boss contacts keep derived fields strictly null (never 0 or false)
    const blankBuilder = createMidwayTraceBuilder();
    blankBuilder.addMidwayRow(sampleMidwayJSONL(9149999027)[0]);
    const blankTrace = blankBuilder.finish();
    const blankAudit = midwayTeamAudit(blankTrace)!;
    expect(blankAudit.team_boss_damage_dealt).toBeNull();
    expect(blankAudit.heroes[0].total_boss_damage_dealt).toBeNull();
    expect(blankAudit.heroes[0].total_deaths).toBeNull();
    expect(blankAudit.heroes[0].has_defensive_save_at_latest_boss).toBeNull();
    expect(blankAudit.heroes[0].latest_boss_sockets).toBeNull();
    expect(blankAudit.gaps).toContain('combat_events_missing_damage_and_deaths_unknown');
    expect(blankAudit.gaps).toContain('no_boss_fights_recorded_in_trace');
  });

  it('builds 0-to-1 pve_breakthrough_plan (4-role starter squads, exchange plan, and live .dem clear diff) + humanizes real .dem units & parts', async () => {
    // 1. Ask mode 0-to-1 breakthrough plan
    const askBody = { mode: 'ask', hero: 'sniper', lang: 'zh', question: '一直卡在pve打不过怎么办' };
    const planOut = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'sniper', stuck_boss: 'sven', points: 24 }, { body: askBody }));
    expect(planOut.top_n5_heroes.length).toBeGreaterThan(0);
    expect(planOut.recommended_starter_squads.length).toBeGreaterThanOrEqual(1);
    expect(planOut.recommended_starter_squads[0]).toHaveLength(4);
    expect(planOut.exchange_plan.points).toBe(24);
    expect(planOut.exchange_plan.groups[0].points_cost).toBeGreaterThan(0);
    expect(planOut.exchange_plan.groups[0].cumulative_points).toBe(planOut.exchange_plan.groups[0].points_cost);
    expect(planOut.exchange_plan.groups.at(-1).cumulative_points).toBe(24);
    expect(planOut.exchange_plan.groups.reduce((s: number, g: any) => s + g.points_cost, 0)).toBe(24);
    expect(planOut.stuck_checklist.focus).toBe('斯温');
    expect(planOut.current_hero_plan.hero).toBe('狙击手');

    // 2. Review mode live .dem clear diff + intermediate part localization + unit/ability humanization
    const b = createMidwayTraceBuilder();
    const rows = sampleMidwayJSONL(9149999026);
    // Inject an intermediate part (`lifesteal` / Morbid Mask) like real replay 9142103400
    (rows[1] as any).heroes[0].items.push({ slot: 2, key: 'lifesteal', sockets: [] });
    for (const row of rows) b.addMidwayRow(row);
    for (const row of sampleEventsJSONL()) b.addEvent(row);
    b.addEvent({
      t: 1500.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_cosmic_roshan',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'dark_carnival_roshan_grab_and_throw',
    });
    for (const row of sampleStatesJSONL()) b.addState(row);
    const trace = b.finish();

    const reviewBody = { mode: 'review', hero: 'sniper', lang: 'zh', run: { id: '9149999026', stage: 'second', boss: 'sven', notes: '' } };
    const diffOut = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'sniper' }, { body: reviewBody, trace }));
    expect(diffOut.replay_clear_diff.source).toBe('live_dem_replay');
    expect(diffOut.replay_clear_diff.verified_difficulty).toBe('N5');
    // Only 1 of the 2 deaths in this trace (Sven @ 1320s, not Roshan @ 1500s) has a pre-death state sample
    expect(diffOut.replay_clear_diff.ready_saves_telemetry_complete).toBe(false);
    expect(diffOut.replay_clear_diff.deaths_with_ready_unused_save).toBeNull();
    expect(diffOut.replay_clear_diff.observed_deaths_with_ready_unused_save).toBe(1);
    expect(diffOut.replay_clear_diff.held_defensive_saves).toContain('飓风长戟');

    const projZh = projectMidwayTrace(trace, 'sniper', 'zh')!;
    expect(projZh.team_audit?.heroes).toHaveLength(4);
    const lifestealItem = projZh.battles[0].items?.find((it: any) => it.key === 'lifesteal');
    expect(lifestealItem?.label).toBe('吸血面具');
    const roshanDeath = projZh.deaths?.items.find((d: any) => d.killer === 'npc_dota_cosmic_roshan');
    expect(roshanDeath?.killer_label).toBe('寰宇肉山');
    expect(roshanDeath?.fatal_ability_label).toBe('肉山抓投');
    expect(humanizeMidwayUnit('npc_dota_cosmic_roshan', 'en')).toBe('Cosmic Roshan');
    expect(humanizeMidwayAbility('dark_carnival_roshan_grab_and_throw', 'en')).toBe('Roshan Grab & Throw');

    // Regression: when the latest boss (Cogliacci) lacks an inventory snapshot while an earlier boss (Sven) has one,
    // latest boss equipment MUST stay strictly null (never fall back to Sven), and partial damage sums stay null + observed!
    const missingSockBuilder = createMidwayTraceBuilder();
    const missingRows = sampleMidwayJSONL(9149999028).filter((r) => !(r.type === 'boss_contact' && r.boss === 'cogliacci'));
    for (const row of missingRows) missingSockBuilder.addMidwayRow(row);
    for (const row of sampleEventsJSONL()) missingSockBuilder.addEvent(row);
    const missingLatestTrace = missingSockBuilder.finish();
    const missLatestTeam = midwayTeamAudit(missingLatestTrace)!;
    const missLatestSniper = missLatestTeam.heroes.find((h: any) => h.hero === 'sniper')!;
    expect(missLatestSniper.has_defensive_save_at_latest_boss).toBeNull();
    expect(missLatestSniper.held_defensive_saves_at_latest_boss).toBeNull();
    expect(missLatestSniper.latest_boss_sockets).toBeNull();
    expect(missLatestTeam.gaps).toContain('some_heroes_missing_latest_boss_contact_inventory');
    // Partial boss damage (Sniper only damaged Sven, not Cogliacci; teammates had no recorded damage) keeps totals & share null
    expect(missLatestSniper.total_boss_damage_dealt).toBeNull();
    expect(missLatestSniper.observed_boss_damage_dealt).toBe(18500);
    expect(missLatestSniper.boss_damage_share_pct).toBeNull();
    expect(missLatestTeam.team_boss_damage_dealt).toBeNull();
    expect(missLatestTeam.observed_team_boss_damage_dealt).toBe(18500);
    expect(missLatestTeam.gaps).toContain('partial_boss_damage_telemetry_some_fights_or_heroes_unrecorded');

    // Regression: when the latest boss IS present (Sven only) and one item has `sockets: null`, empty sockets & penalties stay null + gaps preserved
    const missingSockOnlySvenBuilder = createMidwayTraceBuilder();
    const svenOnlyRows = sampleMidwayJSONL(9149999030).filter((r) => r.boss !== 'cogliacci');
    for (const row of svenOnlyRows) missingSockOnlySvenBuilder.addMidwayRow(row);
    for (const row of sampleEventsJSONL()) missingSockOnlySvenBuilder.addEvent(row);
    const missingTrace = missingSockOnlySvenBuilder.finish();
    const missTeam = midwayTeamAudit(missingTrace)!;
    const missSniper = missTeam.heroes.find((h: any) => h.hero === 'sniper')!;
    expect(missSniper.latest_boss_sockets?.sockets_complete).toBe(false);
    expect(missSniper.latest_boss_sockets?.empty_sockets).toBeNull();
    expect(missSniper.latest_boss_sockets?.penalty_ids).toBeNull();
    expect(missSniper.latest_boss_sockets?.items_missing_sockets).toBe(1);
    expect(missTeam.gaps).toContain('some_items_missing_socket_records');

    const missPlan = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'sniper' }, { body: reviewBody, trace: missingTrace }));
    expect(missPlan.replay_clear_diff.sockets_complete_at_latest_boss).toBe(false);
    expect(missPlan.replay_clear_diff.empty_sockets_at_latest_boss).toBeNull();
    expect(missPlan.replay_clear_diff.eldritch_penalties_at_latest_boss).toBeNull();
    expect(missPlan.gaps).toContain('some_items_missing_socket_records');

    // Regression: partial death telemetry keeps deaths_with_ready_unused_save null + propagates death gaps,
    // and summon kills during a boss window preserve the summon's killer_label instead of overwriting with bossName.
    const partialBuilder = createMidwayTraceBuilder();
    for (const row of sampleMidwayJSONL(9149999029)) partialBuilder.addMidwayRow(row);
    // Death 1 at 1320.1 with pre-death state showing NO ready saves (both on CD)
    partialBuilder.addEvent({
      t: 1320.1,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_sven_automaton',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
      inflictor: 'sven_automaton_cleave_wave',
    });
    partialBuilder.addState({
      t: 1319.5,
      hero: 'sniper',
      entity_kind: 'real_hero',
      hp: 1500,
      max_hp: 2400,
      controls: { stunned: false, silenced: false },
      items: [{ slot: 1, name: 'item_black_king_bar', cooldown: 15 }],
    });
    // Death 2 at 2180.0 killed by Cogliacci box clown with NO pre-death state sample
    partialBuilder.addEvent({
      t: 2180.0,
      type: 'DOTA_COMBATLOG_DEATH',
      attacker: 'npc_dota_cogliacci_box_clown',
      target: 'npc_dota_hero_sniper',
      target_hero: true,
      target_illusion: false,
    });
    const partialTrace = partialBuilder.finish();
    const partialTeam = midwayTeamAudit(partialTrace)!;
    const partialSniper = partialTeam.heroes.find((h: any) => h.hero === 'sniper')!;
    expect(partialSniper.total_deaths).toBe(2);
    expect(partialSniper.deaths_with_pre_death_state).toBe(1);
    expect(partialSniper.ready_saves_telemetry_complete).toBe(false);
    expect(partialSniper.deaths_with_ready_unused_save).toBeNull();
    expect(partialSniper.observed_deaths_with_ready_unused_save).toBe(0);
    expect(partialTeam.gaps).toContain('some_deaths_lack_pre_death_state_sample_ready_saves_unknown');

    const partialPlan = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'sniper' }, { body: reviewBody, trace: partialTrace }));
    expect(partialPlan.replay_clear_diff.deaths_with_ready_unused_save).toBeNull();
    expect(partialPlan.gaps).toContain('some_deaths_lack_pre_death_state_sample_ready_saves_unknown');

    const clownDeaths = stripToolEvidence(runMidwayTool('pve_replay_death_audit', { boss: 'cogliacci' }, { body: reviewBody, trace: partialTrace }));
    expect(clownDeaths.deaths[0].boss).toBe('木偶王');
    expect(clownDeaths.deaths[0].killer_label).toBe('盒中小丑');

    // Regression: latest boss selection uses timestamp rather than array position when earlier boss lacks contact snapshot
    const outOfOrderBuilder = createMidwayTraceBuilder();
    const oooRows = sampleMidwayJSONL(9149999031).filter((r) => !(r.type === 'boss_contact' && r.boss === 'sven'));
    for (const row of oooRows) outOfOrderBuilder.addMidwayRow(row);
    for (const row of sampleEventsJSONL()) outOfOrderBuilder.addEvent(row);
    const oooTrace = outOfOrderBuilder.finish();
    // Builder orders bosses with contacts first ([cogliacci @ 2100s, sven @ 1280s])
    expect(oooTrace.boss_fights[0].boss).toBe('cogliacci');
    expect(oooTrace.boss_fights[1].boss).toBe('sven');
    const oooTeam = midwayTeamAudit(oooTrace)!;
    const oooSniper = oooTeam.heroes.find((h: any) => h.hero === 'sniper')!;
    expect(oooSniper.latest_boss_sockets?.boss).toBe('cogliacci');
    expect(oooSniper.has_defensive_save_at_latest_boss).toBe(true);
    expect(oooSniper.held_defensive_saves_at_latest_boss).toEqual(['hurricane_pike']);

    // Regression: pve_breakthrough_plan honors hero's real N5 core stat track (Dawnbreaker -> attack, Spirit Breaker -> spells)
    const { parseMidwayBody } = await import('../../lib/agent/midway/advisor.js');
    const dawnBody = parseMidwayBody({
      mode: 'ask',
      hero: 'dawnbreaker',
      lang: 'en',
      question: 'How should I spend 24 points?',
    });
    expect((dawnBody as any).core).toBe('attack');
    const dawnPlan = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'dawnbreaker', points: 24 }, { body: dawnBody }));
    expect(dawnPlan.exchange_plan.groups.map((g: any) => g.track)).toContain('Attack');
    expect(dawnPlan.exchange_plan.groups.map((g: any) => g.track)).not.toContain('Spells');
    const sbBody = parseMidwayBody({
      mode: 'ask',
      hero: 'spirit_breaker',
      lang: 'en',
      question: 'How should I spend 24 points?',
    });
    expect((sbBody as any).core).toBe('spells');
    const sbPlan = stripToolEvidence(runMidwayTool('pve_breakthrough_plan', { hero: 'spirit_breaker', points: 24 }, { body: sbBody }));
    expect(sbPlan.exchange_plan.groups.map((g: any) => g.track)).toContain('Spells');
    expect(sbPlan.exchange_plan.groups.map((g: any) => g.track)).not.toContain('Attack');
  });
});
