// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { clearAgentCaches, type EvidenceItem } from '../agent/api';
import type { Playback } from './playback';
import { ReplayRecord } from './ReplayRecord';

const first='log:cast:834', second='log:cast:835';
const board={
  match_id:'9100904020',me:'beastmaster',from:0,to:2551,
  events:[{ t:1318.7,kind:'cast',row:43729,ref:first },{ t:1318.7,kind:'cast',row:43731,ref:second }],
} as Playback;
const item:EvidenceItem={clock:'21:58',fact:'先后施法',refs:[second]};
const answer=(ref:string,by:string)=>Response.json({
  status:'ok',kind:'log',ref,names:{[by]:by},record:{by,t:1318.7,kind:'cast',clock:'21:58'},
});
const close=vi.fn(), cue=vi.fn();
const view={board,item,lang:'zh' as const,onClose:close,cue};
beforeEach(()=>{
  Object.defineProperties(HTMLDialogElement.prototype,{
    showModal:{configurable:true,value(this:HTMLDialogElement){this.open=true;}},
    close:{configurable:true,value(this:HTMLDialogElement){
      if (this.open) { this.open=false; this.dispatchEvent(new Event('close')); }
    }},
  });
});
afterEach(()=>{
  cleanup(); clearAgentCaches(); vi.clearAllMocks(); vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype,'close');
});

describe('checking one of several records for the same play',()=>{
  it('opens the exact action from the heading and preserves the version of the cited review', async()=>{
    const fetch=vi.fn(async (_url:string)=>answer(second,'天怒法师'));
    vi.stubGlobal('fetch',fetch);
    render(<ReplayRecord {...view} context={{model:'deepseek-flash',version:169}}/>);
    await screen.findByText('天怒法师');
    const q=new URL(fetch.mock.calls[0][0],'https://example.org').searchParams;
    expect(Object.fromEntries(q)).toMatchObject({hero:'beastmaster',ref:second,model:'deepseek-flash',lang:'zh',version:'169'});
    fireEvent.click(within(document.querySelector('dialog header')!).getByText('21:58.7'));
    expect(cue).toHaveBeenCalledWith(1318.7,second);
    expect(close).toHaveBeenCalledOnce();
  });
  it('retains good records, retries a failed one and matches each row to its own clock button',async()=>{
    let n=0;
    const fetch=vi.fn(async (url:string)=>{
      const ref=new URL(url,'https://example.org').searchParams.get('ref');
      if(ref===first) return answer(first,'幻刺');
      if(++n===1) return new Response(null,{status:503});
      return answer(second,'天怒');
    });
    vi.stubGlobal('fetch',fetch);
    render(<ReplayRecord {...view} item={{...item,refs:[first,second,first]}}/>);
    fireEvent.click(await screen.findByRole('button',{name:'重试'}));
    const mage=await screen.findByText('天怒');
    expect(screen.getAllByText('幻刺')).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(3);
    fireEvent.click(within(mage.closest<HTMLElement>('.ag-rec')!).getByText('21:58.7'));
    expect(cue).toHaveBeenCalledWith(1318.7,second);
  });
  it('keeps the sampled clock, the start of the push and the exact building log independently playable',async()=>{
    const ref='sieges:beastmaster:7';
    const film:Playback={...board,events:[{t:1500.9,kind:'building',ref:'log:building:5',cite:ref,pushFrom:1500}]};
    const record={clock:'25:00',until:'25:00',building:'goodguys_tower2_top',pushed_by:'my_team',
      took_it:true,fell_at:'25:00',hitting:['beastmaster'],owners_near:[],owners_not_near:[],pushing_side_not_hitting:[],
      positions_from_me_at_fall:{clock:'25:00',distance:{sven:14579}}};
    render(<ReplayRecord {...view} board={film} item={{...item,clock:'25:00',refs:[ref]}}
      context={{snapshot:'live',localSnapshot:{cited_records:{[ref]:{kind:'sieges',record}}}}}/>);
    await screen.findByText('14579');
    fireEvent.click(document.querySelector('header .rd-jump')!);
    fireEvent.click(document.querySelector('table .rd-jump')!);
    fireEvent.click(screen.getByText('25:00.9'));
    expect(cue.mock.calls).toEqual([[1500,undefined],[1500,undefined],[1500.9,'log:building:5']]);
  });
  it('jumps to the BKB and the death in their original log order even at the same tenth',async()=>{
    const ref='fights:beastmaster:12';
    const film:Playback={...board,events:[
      {t:2017.5,kind:'item',row:73570,ref:'log:item_use:906'},
      {t:2017.5,kind:'death',row:73612,ref:'log:death:70'},
    ]};
    const side={took_part:[],ultimates_ready:[],ultimates_not_ready:[],black_king_bars_ready:[],not_in_it:[]};
    const record={clock:'33:31',my_team:side,enemy:side,
      player_samples:{logged_bkb_uses_from_engagement:[{clock:'33:37',t:2017.5,actor:'phantom_assassin',row:73570}]},
      deaths_in_order:[{clock:'33:37',t:2017.5,hero:'necrolyte',killer:'beastmaster',row:73612}]};
    render(<ReplayRecord {...view} board={film} item={{...item,clock:'33:31',refs:[ref]}}
      context={{snapshot:'live',localSnapshot:{cited_records:{[ref]:{kind:'fights',record}}}}}/>);
    const actions=await screen.findAllByText('33:37.5');
    expect(actions).toHaveLength(2);
    for (const action of actions) fireEvent.click(action);
    expect(cue.mock.calls).toEqual([[2017.5,'log:item_use:906'],[2017.5,'log:death:70']]);
  });
  it('resolves a timeline row by log index and exact clock, without a network request for a local record',async()=>{
    const fetch=vi.fn();
    vi.stubGlobal('fetch',fetch);
    const ref='timeline:1317-1320';
    const cast={t:1318.7,clock:'21:58',kind:'cast',hero:'skywrath_mage',ability:'skywrath_mage_arcane_bolt',target:'axe'};
    const record={clock:'21:57',positions_at_start:[],events:[{...cast,row:43731},{...cast,t:1319.1,clock:'21:59',row:43729}]};
    render(<ReplayRecord {...view} item={{...item,clock:'21:57',refs:[ref]}}
      context={{snapshot:'live',localSnapshot:{cited_records:{[ref]:{kind:'timeline',record}}}}}/>);
    await waitFor(()=>expect(document.querySelectorAll('.ag-events button')).toHaveLength(2));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('21:58.7'));
    expect(cue).toHaveBeenCalledWith(1318.7,second);
  });
});
