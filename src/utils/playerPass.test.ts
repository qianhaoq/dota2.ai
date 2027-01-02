import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { buildMatchBrief, earlyDeathWindows } from '../../lib/agent/matchBrief.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { runDeepReview } from '../../lib/agent/deepReview.js';
import { createFailover } from '../../lib/agent/failover.js';
import { createAgentService } from '../../lib/agent/service.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { bindPlayers, checkedCue, inspectPlayers, playerDossier, recheckPlayers } from '../../lib/agent/review/players.js';
import { fillMissingPlayers, SUBMIT_PLAYERS } from '../../lib/agent/review/playerPass.js';
import { tideStudy } from '../../scripts/tide-study.mjs';
import { studyComplete } from '../../scripts/coach-study.mjs';

const bytes = gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9091400302.json.gz', import.meta.url)));
const trace = linkHeroNames(JSON.parse(bytes.toString()));
const hero = 'tidehunter';
const id = String(trace.match_id);
const dossier = playerDossier(trace)!;
const rows = (lang = 'zh') => tideStudy(lang).review.players;
const raw = rows();
const call = (players:unknown) => ({toolCalls:[{name:'submit_players', id:'pass', args:{players}}],
  usage:{input:347,output:28,input_uncached:347,cache_read:0,source:'provider_usage'}});
function coach(edit:(x:any, index:number)=>any) {
  let submissions=0;
  return vi.fn(async (request:any)=>{
    const response:any=await studyComplete(request);
    const line=response.toolCalls?.find((c:any)=>c.name==='submit_review');
    if(line)line.args=edit(line.args,submissions++);
    return response;
  });
}
const run=(complete:any, completePlayers:any, options:Record<string,unknown>={}) =>
  runDeepReview({complete,completePlayers,trace,hero,lang:'zh',...options}) as Promise<any>;

describe('opening lane decisions',()=>{
  const windows=(source:any)=>earlyDeathWindows(source,buildMatchBrief(source,hero,{lang:'zh'}),{perspective:hero,lang:'zh'});
  it('offers a bounded index of actions to look up without declaring the deaths verified',async()=>{
    const main=coach(x=>x);
    const review=await run(main,null);
    const user=main.mock.calls[0][0].messages[0].content;
    const preview=JSON.parse(user.slice(user.indexOf('{'))).lane_actions;
    expect(preview.guide).toContain('death_context');
    const rows=preview.first_deaths_before_10;
    expect(JSON.stringify(rows)).not.toContain('death:tidehunter');
    expect(rows).toEqual(windows(trace));
    expect(JSON.stringify(rows).length).toBeLessThan(1000);
    expect(review.status).toBe('ok');
  });
  it('discloses recorded actions and the signed distance rather than inferring the cause of a death',()=>{
    const rows=windows(trace);
    if (!rows) throw new Error('missing lane timeline');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({clock:'4:21',near_start:'4:09',doing:'farming',hp_share:.47});
    expect(rows[1]).toMatchObject({clock:'6:07',near_start:'5:55',doing:null,hp_share:.2,moved_toward_own_fountain:-1328});
    for(const row of rows){
      const record=(resolveRef(trace,'death:tidehunter:'+row.index,{hero,lang:'zh'}) as any).record;
      expect(row).toMatchObject({clock:record.clock,killer:record.killer,near_start:record.opening_sample.clock,
        hp_share:record.health_share_at_window_start,moved_toward_own_fountain:record.moved_toward_own_fountain});
      if(row.doing)expect(record.snapshots[0].me.doing).toBe(row.doing);
    }
  });
  it('does not carry actions, movement or health over from a different sample or source',()=>{
    expect(windows({...trace,creep_kills:undefined})?.[0]?.doing??null).toBeNull();
    expect(windows({...trace,states:undefined})).toBeNull();
    expect(windows({...trace,deaths:undefined})).toBeNull();
    const states=trace.states.map((s:any,i:number)=>i===0?{...s,x:s.x.map(()=>null),hp:s.hp.map(()=>null)}:s);
    for(const row of windows({...trace,states})??[]){
      expect(row.hp_share).toBeNull();
      expect(row.moved_toward_own_fountain).toBeNull();
    }
    const opening=trace.states.map((s:any,i:number)=>i===0?{...s,alive:s.alive.map((v:any,n:number)=>n+trace.t0===249?null:v)}:s);
    expect(windows({...trace,states:opening})?.map((r:any)=>r.clock)).toEqual(['6:07','8:12']);
  });
});

describe('match-local clip language and context',()=>{
  it.each([['venomancer','剧毒术士'],['alchemist','炼金术士'],['silencer','沉默术士']])('checks the complete Chinese name of %s and later mentions independently',(slug,full)=>{
    const roster=dossier.rows.map((r:any)=>r.hero);
    roster[2]=slug;
    expect(checkedCue(full+'先别进场。','zh',38,roster)).toBe(true);
    expect(checkedCue(full+'先等术士交大。','zh',38,roster)).toBe(false);
    expect(checkedCue('术士先等'+full+'出手。','zh',38,roster)).toBe(false);
    expect(checkedCue(full+'先别进场。','zh',38,dossier.rows.map((r:any)=>r.hero))).toBe(false);
  });
  it('retains a real Venomancer cue in a match without Warlock',()=>{
    const bytes = gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)));
    const seats = playerDossier(linkHeroNames(JSON.parse(bytes.toString())))!;
    const row=seats.rows.find((r:any)=>r.hero==='venomancer')!;
    const note={hero:row.hero,ref:row.clips[0][0],text:'剧毒术士插眼前，先想好撤退的路。'};
    expect(bindPlayers([note],seats,'zh')).toHaveLength(1);
    expect(bindPlayers([{...note,text:'剧毒术士等术士先手。'}],seats,'zh')).toHaveLength(0);
  });
  it('labels spells in the active language and confines earlier and later actions to the supplied seat and clip',async()=>{
    let captured:any;
    const complete=async (request:any)=>{captured=JSON.parse(request.messages[0].content);return call(raw);};
    await fillMissingPlayers({complete,dossier,players:[],lang:'zh',signal:new AbortController().signal});
    const first=captured.rows[0];
    expect(first.names).toMatchObject({tidehunter:'潮汐猎人',tidehunter_ravage:'毁灭',item_blink:'闪烁匕首'});
    let seen=0;
    for (const seat of captured.rows) {
      for (const [ref,other] of Object.entries(seat.nearby) as [string,any[][]][]) {
        const clip=seat.clips.find((c:any)=>c[0]===ref);
        expect(other.length).toBeLessThanOrEqual(2);
        for (const [s,kind,,actor,target] of other) {
          expect(Math.abs(s-clip[1])).toBeLessThanOrEqual(4);
          expect(s).not.toEqual(clip[1]);
          expect(['cast','death','item']).toContain(kind);
          expect([actor,target]).toContain(seat.hero);
          seen++;
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
    expect(captured.format).toContain('seconds');
  });
});

describe('personal replay cues on an admitted review',()=>{
  it('checks each draft independently, keeps the repair and recovers omitted seats from the first draft',async()=>{
    const text='毁灭先留给跳进来的对手。';
    const complete=coach((draft,round)=>round===0
      ? {...draft,verdict:'在 87:39 打出 9876543 点伤害。',players:[...raw.slice(0,9),{...raw[9],ref:'bogus'}]}
      : {...draft,players:[{...raw[0],text},raw[9],{...raw[1],text:'在高地看见了对手。'}]});
    const fill=vi.fn();
    const result=await run(complete,fill);
    expect(result.status).toBe('ok');
    expect(result.repair_rounds).toBe(1);
    expect(result.review.players).toEqual(bindPlayers([{...raw[0],text},...raw.slice(1)],dossier,'zh'));
    expect(result.review.players).toHaveLength(10);
    expect(result.review.verdict).not.toContain('9876543');
    expect(fill).not.toHaveBeenCalled();
  });

  it.each(['en','zh','ru','es'])('fills only uncited seats once, counts usage and keeps the primary independent in %s',async lang=>{
    const all=rows(lang);
    const complete=coach(x=>({...x,players:[all[0],{...all[1],ref:'made_up'}]}));
    const fill=vi.fn(async(request:any)=>{
      expect(request.tools).toEqual([SUBMIT_PLAYERS]);
      const input=JSON.parse(request.messages[0].content);
      expect(Object.keys(input).sort()).toEqual(['format','rows']);
      expect(input.rows).toHaveLength(9);
      expect(input.rows.some((r:any)=>r.hero===all[0].hero)).toBe(false);
      expect(request.messages[0].content).not.toMatch(/account|player_history|highlights|verdict|case_id/);
      return call(all.slice(1));
    });
    const result=await run(complete,fill,{lang});
    expect(result.status).toBe('ok');
    expect(fill).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(result.steps).toBe(3);
    expect(result.usage.stages.players).toMatchObject({input:347,output:28,requested:9,accepted:9,status:'complete'});
    expect(result.usage.input).toBe(347);
    expect(result.review.players).toHaveLength(10);
    expect(result.review.players).toEqual(recheckPlayers(result.review.players,dossier,lang));
    expect(result.reviews[lang].players).toEqual(result.review.players);
  });

  it('a bogus ref, a cross-seat substitution, a sight claim and a second draft of a verified seat all fail closed',async()=>{
    const players=bindPlayers(raw.slice(0,1),dossier,'zh');
    const got=await fillMissingPlayers({complete:async()=>call([
      {...raw[0],text:'教练重新改写。'}, {...raw[1],ref:'foo'}, {...raw[2],ref:raw[7].ref},
      {...raw[3],text:'他看见了熊战士。'}, raw[4], raw[4],
    ]),dossier,players,lang:'zh',signal:undefined});
    expect(got?.status).toBe('partial');
    expect(got?.notes).toEqual(bindPlayers([raw[4]],dossier,'zh'));
  });

  it('does not spend beyond the step budget or for followers, disabled notes or a complete shared batch',async()=>{
    const fill=vi.fn();
    const notes=bindPlayers(raw,dossier,'zh');
    for(const config of [{maxSteps:2},{ten:{dossier,busy:true}},{ten:{dossier:null}},{ten:{dossier,notes}}]){
      const result=await run(coach(x=>({...x,players:undefined})),fill,config);
      expect(result.status).toBe('ok');
      expect(result.review.players).toEqual('ten' in config?config.ten?.notes:undefined);
      expect(result.steps).toBe(2);
    }
    expect(fill).not.toHaveBeenCalled();
    const signal=AbortSignal.abort();
    expect(await fillMissingPlayers({complete:fill,dossier,players:[],lang:'zh',signal})).toBeNull();
    expect(fill).not.toHaveBeenCalled();
  });

  it('retains the verified primary on failure or truncation, without a retry',async()=>{
    for(const response of [()=>{throw new Error('offline')},()=>({...call(raw),truncated:true}),()=>({toolCalls:[{name:'submit_review'}]})]){
      const fill=vi.fn(response);
      const result=await run(coach(x=>({...x,players:undefined})),fill);
      expect(result.status).toBe('ok');
      expect(result.review.verdict).toBe(tideStudy('zh').review.verdict);
      expect(result.review.players).toBeUndefined();
      expect(result.usage.stages.players.accepted).toBe(0);
      expect(fill).toHaveBeenCalledTimes(1);
    }
  });

  it('does not start an optional pass on a barred or different engine or fail over on error',async()=>{
    const first=vi.fn(async()=>call(raw));
    const second=vi.fn(async()=>{throw new Error('unavailable');});
    let down=true;
    const engine=createFailover({engines:[{name:'first',complete:first},{name:'second',complete:second,barred:()=>down}]});
    const request={messages:[{role:'user',content:'one action'}],tools:[SUBMIT_PLAYERS]};
    expect(await engine.completeOptional('missing',request)).toBeNull();
    expect(await engine.completeOptional('second',request)).toBeNull();
    expect(second).not.toHaveBeenCalled();
    down=false;
    await expect(engine.completeOptional('second',request)).rejects.toThrow('unavailable');
    expect(await engine.completeOptional('second',request)).toBeNull();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect((await engine.completeOptional('first',request))?.engine).toBe('first');
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('serves all ten anchored notes after restart with no additional provider work',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'players-'));
    try{
      const main=coach(x=>({...x,players:undefined}));
      const complete=vi.fn(async (req:any)=>req.tools.some((x:any)=>x.name==='submit_players')?call(raw):main(req));
      const make=()=>createAgentService({
        traces:{get:async()=>JSON.parse(bytes.toString())},reviewDir:dir,complete,model:'deepseek-flash',
        fillPlayerNotes:true,reparseOldTraces:false,
      }) as any;
      const svc=make();
      expect((await svc.start(id,hero,'zh')).status).toBe('running');
      await vi.waitFor(async()=>expect((await svc.status(id,hero,'zh')).status).toBe('ready'),{timeout:5000});
      const ready=await svc.status(id,hero,'zh');
      expect(ready.usage.stages.players.accepted).toBe(10);
      expect(ready.review.players).toEqual(bindPlayers(raw,dossier,'zh'));
      expect(complete).toHaveBeenCalledTimes(3);
      const cached=await make().status(id,hero,'zh');
      expect(cached.review.players).toEqual(ready.review.players);
      expect(complete).toHaveBeenCalledTimes(3);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('accepts an exact clip clock and lowercase common English/Spanish words on Axe in 9100904020 while failing closed on fabricated claims and off-roster heroes',async()=>{
    const bmBytes = gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)));
    const bmDossier = playerDossier(linkHeroNames(JSON.parse(bmBytes.toString())))!;
    const axeRow = bmDossier.rows.find((r:any)=>r.hero==='axe')!;
    // log:cast:1119 is Axe Culling Blade on Sven at 1668.4s (27:48), with Berserker's Call in nearby.
    const cull = axeRow.clips.find((c:any)=>c[0]==='log:cast:1119')!;
    expect(cull[1]).toBe(1668.4);

    // Bug 1 regression: exact clip clock ("27:48") previously passed checkedCue() but failed verifyText() with kind:'time'.
    const withClock = {
      hero: 'axe',
      ref: 'log:cast:1119',
      text: "At 27:48 Axe chained Berserker's Call into Culling Blade on Sven — check whether allies could follow.",
    };
    expect(bindPlayers([withClock], bmDossier, 'en')).toHaveLength(1);
    expect(recheckPlayers(bindPlayers([withClock], bmDossier, 'en'), bmDossier, 'en')).toHaveLength(1);

    // Bug 2 regression: lowercase prose words ("tiny", "doom", "bane", "dazzle", "juggernaut", Spanish "largo"/"muerta")
    // must not collide with off-roster heroes.
    for (const [lang, text] of [
      ['en', "Axe caught Sven through a tiny gap with Berserker's Call and Culling Blade — check the entry."],
      ['en', "Axe sealed Sven's doom with Culling Blade after Berserker's Call — check whether his team could follow."],
      ['en', "Battle Hunger was the bane of Sven before Culling Blade landed — check the target order."],
      ['en', "Axe played like a juggernaut to dazzle Sven before Culling Blade — check whether allies could follow."],
      ['es', "Axe encadenó Llamada del Berserker tras un largo intercambio contra Sven — revisa el seguimiento."],
      ['es', "Phantom Assassin quedó muerta antes de poder responder mientras Axe remató a Sven con Hoja Selectiva."],
    ] as const) {
      expect(bindPlayers([{ hero: 'axe', ref: 'log:cast:1119', text }], bmDossier, lang)).toHaveLength(1);
    }

    // Pre-horn negative clock check via clockToSeconds: -0:30 matches -30.4s, rejects +0:30 and -0:31.
    const bmRoster = bmDossier.rows.map((r:any)=>r.hero);
    expect(checkedCue('At -0:30 Axe contested the bounty rune.', 'en', -30.4, bmRoster)).toBe(true);
    expect(checkedCue('At 0:30 Axe contested the bounty rune.', 'en', -30.4, bmRoster)).toBe(false);
    expect(checkedCue('At -0:31 Axe contested the bounty rune.', 'en', -30.4, bmRoster)).toBe(false);

    // Strict verification preserved (zero false-negatives): wrong clock, fabricated numbers, sight claims,
    // capitalized off-roster heroes (Tiny/Doom/Largo/Muerta/Dazzle/Undying/Ursa), handles, and bogus/cross-seat refs all still fail closed.
    const expectedRejections: [any, string, string][] = [
      [{ hero: 'axe', ref: 'log:cast:1119', text: "At 27:49 Axe used Culling Blade on Sven." }, 'en', 'clock_mismatch'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "At 22:11 Axe used Culling Blade on Sven." }, 'en', 'clock_mismatch'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe hit 3 heroes with Berserker's Call before Culling Blade." }, 'en', 'number'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe saw Sven low and cast Culling Blade." }, 'en', 'sight'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe blinked into Tiny and cast Culling Blade on Sven." }, 'en', 'off_roster_hero'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe waited for Doom before Culling Blade on Sven." }, 'en', 'off_roster_hero'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe esperó a Largo antes de usar Hoja Selectiva sobre Sven." }, 'es', 'off_roster_hero'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe esperó a Muerta antes de usar Hoja Selectiva sobre Sven." }, 'es', 'off_roster_hero'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe jumped Dazzle before Culling Blade on Sven." }, 'en', 'off_roster_hero'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe jumped Juggernaut before Culling Blade on Sven." }, 'en', 'off_roster_hero'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe copied ursa and blinked onto Sven." }, 'en', 'off_roster_hero'],
      [{ hero: 'axe', ref: 'log:cast:1119', text: "Axe used Culling Blade (cast:axe:culling_blade:1) on Sven." }, 'en', 'handle_or_markup'],
      [{ hero: 'axe', ref: 'log:cast:999999', text: "Axe cast Culling Blade on Sven." }, 'en', 'unknown_ref'],
    ];
    for (const [entry, lang, reason] of expectedRejections) {
      const inspected = inspectPlayers([entry], bmDossier, lang);
      expect(inspected.notes).toHaveLength(0);
      expect(inspected.rejected).toEqual([{ hero: entry.hero, ref: entry.ref, reason }]);
    }

    // Bug 3 regression: fillMissingPlayers & stages.players surface structured rejection + unknown_hero + omission diagnostics.
    const got: any = await fillMissingPlayers({
      complete: async () => call([
        { hero: 'axe', ref: 'log:cast:1119', text: "Axe blinked into Tiny and cast Culling Blade." },
        { hero: 'necrophos', ref: 'log:cast:1', text: "Necrophos held Reaper's Scythe." },
        { hero: 'phantom_assassin', ref: bmDossier.rows[1].clips[0][0], text: "Phantom Assassin committed early — review the entry order." },
      ]),
      dossier: bmDossier,
      players: [],
      lang: 'en',
      signal: undefined,
    });
    expect(got?.status).toBe('partial');
    expect(got?.notes.map((n:any)=>n.hero)).toEqual(['phantom_assassin']);
    expect(got?.rejected).toContainEqual({ hero: 'axe', ref: 'log:cast:1119', reason: 'off_roster_hero' });
    expect(got?.rejected).toContainEqual({ hero: 'necrophos', ref: 'log:cast:1', reason: 'unknown_hero' });
    expect(got?.rejected).toContainEqual({ hero: 'sven', ref: null, reason: 'omitted' });
    expect(got?.rejected?.length).toBe(10);

    // stages.players surfaces rejected diagnostics on partial runs and omits the field on complete runs.
    const partialRun = await run(
      coach(x => ({ ...x, players: undefined })),
      vi.fn(async () => call([raw[0], { ...raw[1], text: '他在高地看见了熊战士。' }])),
    );
    expect(partialRun.usage.stages.players).toMatchObject({ requested: 10, accepted: 1, status: 'partial' });
    expect(partialRun.usage.stages.players.rejected).toContainEqual({ hero: raw[1].hero, ref: raw[1].ref, reason: 'sight' });
    expect(partialRun.usage.stages.players.rejected).toContainEqual({ hero: raw[2].hero, ref: null, reason: 'omitted' });

    const completeRun = await run(
      coach(x => ({ ...x, players: undefined })),
      vi.fn(async () => call(raw)),
    );
    expect(completeRun.usage.stages.players).toMatchObject({ requested: 10, accepted: 10, status: 'complete' });
    expect(completeRun.usage.stages.players).not.toHaveProperty('rejected');
  });
});
