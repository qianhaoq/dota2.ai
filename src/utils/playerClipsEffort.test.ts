import { expect, it, describe } from 'vitest';
import { buildAgentEngines } from '../../lib/agent/engines.js';
import { fillMissingPlayers, SUBMIT_PLAYERS } from '../../lib/agent/review/playerPass.js';

const flash = {
  model: 'deepseek-flash', id: 'deepseek-flash', provider: 'deepseek',
  apiKey: 'test', baseURL: 'https://example.invalid', extraBody: {thinking:{type:'enabled'}},
};
const main = { name: 'submit_review', input_schema: {type:'object'}, description: '' };

function fixture(overrides:Record<string,unknown>={}) {
  const requests:any[] = [];
  const model = {...flash,...overrides};
  const {engines} = buildAgentEngines({
    offer:{default:model.id,models:[model]}, maxTokens:32768, slowMaxMs:1234,
    clientFor:()=>({chat:{completions:{create:async (body:any)=>{
      requests.push(body);
      return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[
        {type:'function',id:'result',function:{name:'submit_players',arguments:'{"players":[]}'}},
      ]}}]};
    }}}}),
  });
  const {complete} = engines[model.id];
  const send = (opts={}) => complete({
    system:'task',messages:[{role:'user',content:'a'}],tools:[SUBMIT_PLAYERS],...opts,
  });
  return {complete,requests,send};
}

describe('one short, independent player clip submission',()=>{
  it('keeps the original provider, ceiling and strict clip binding even for an incomplete batch',async()=>{
    const {complete,requests} = fixture();
    const result = await fillMissingPlayers({
      complete,lang:'en',players:[],signal:undefined,
      dossier:{rows:[{hero:'ursa',slot:0,clips:[['log:cast:2',10,'cast','ursa_enrage',0,null]]}]},
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({reasoning_effort:'low',model:flash.model,max_tokens:32768,thinking:{type:'enabled'}});
    expect(requests[0]).not.toHaveProperty('playerClips');
    expect(requests[0].tools[0].function.name).toBe('submit_players');
    expect(result).toMatchObject({requested:1,notes:[],status:'partial'});
  });
  it('does not modify a main review or an unmarked request, and respects call overrides',async()=>{
    const {send,requests}=fixture();
    await send();
    await send({tools:[main],playerClips:true});
    await send({tools:[SUBMIT_PLAYERS,main],playerClips:true});
    await send({playerClips:true,extraBody:{thinking:{type:'disabled'}}});
    await send({playerClips:true,extraBody:{reasoning_effort:'high'}});
    expect(requests.map(x=>x.reasoning_effort)).toEqual([undefined,undefined,undefined,undefined,'high']);
  });
  it.each([
    [{id:'other'},undefined],
    [{model:'other'},undefined],
    [{provider:'other'},undefined],
    [{extraBody:{thinking:{type:'disabled'}}},undefined],
    [{extraBody:{thinking:{type:'enabled'},reasoning_effort:'high'}},'high'],
  ] as const)('respects the engine configuration %o',async(overrides,expected)=>{
    const {requests,send}=fixture(overrides);
    await send({playerClips:true});
    expect(requests[0].reasoning_effort).toBe(expected);
  });
});
