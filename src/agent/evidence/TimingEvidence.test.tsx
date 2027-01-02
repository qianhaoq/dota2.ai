// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { EvidenceRecordView } from '../EvidenceCard';
import type { EvidenceRecord } from '../api';

afterEach(cleanup);

const proof:EvidenceRecord={
  status:'ok',ref:'cast:beastmaster:primal_roar:7',kind:'cast',
  names:{beastmaster:'兽王',beastmaster_primal_roar:'原始咆哮',phantom_assassin:'幻影刺客',
    necrolyte:'瘟疫法师',item_black_king_bar:'黑皇杖'},
  record:{clock:'30:25',t:1825.6,target:'necrolyte',opposing_ult_or_bkb:{rows:[
    {hero:'mirana',action:'mirana_invis',clock:'30:22.0',earlier_by_s:3.6},
    {hero:'phantom_assassin',action:'item_black_king_bar',clock:'30:34.7',later_by_s:9.1,audited_spell_cooling:true},
  ]}},
};
const down={killed_at:'30:57.2',cannot_respawn_before:'38:57.2'};

describe('timing on an evidence card',()=>{
  it('keeps the real target in the heading and defers opponent actions to an expandable section',()=>{
    const {container}=render(<EvidenceRecordView data={proof} lang="zh" />);
    const heading=container.querySelector('.ag-rec-head')?.textContent;
    expect(heading).toContain('瘟疫法师');
    expect(heading).not.toContain('幻影刺客');
    const details=container.querySelector('details')!;
    expect(details.open).toBe(false);
    details.querySelector('summary')!.click();
    expect(details.open).toBe(true);
    expect(details.textContent).toContain('早 3.6 秒');
    expect(details.textContent).toContain('30:34.7 幻影刺客 · 黑皇杖');
    expect(details.textContent).toContain('晚 9.1 秒');
    expect(details.textContent).toContain('原始咆哮 冷却中');
    expect(details.querySelectorAll('p')[0].textContent).not.toContain('冷却中');
  });

  it.each([
    ['en','Same time','No respawn before 38:57.2'],
    ['zh','同时','38:57.2 前无法重生'],
    ['ru','Одновременно','Возрождение не раньше 38:57.2'],
    ['es','A la vez','No reaparece antes de 38:57.2'],
  ] as const)('does not order a tie or promise a spawn in %s',(lang,tie,floor)=>{
    const {container,rerender}=render(<EvidenceRecordView lang={lang} data={{...proof,
      record:{clock:'30:25',opposing_ult_or_bkb:{rows:[{clock:'30:25.0',hero:'axe',action:'item_black_king_bar',same_tenth:true}]}}}} />);
    expect(container.textContent).toContain(tie);
    expect(container.textContent).not.toContain('NaN');
    for(const [kind,event] of [['decision','after_a_won_fight'],['decision','after_a_tower_fell'],['roshan','kill']]){
      const data={...proof,kind,ref:kind+':tidehunter:1',record:{clock:'35:10',kind:event,seen_by:'kill'}};
      rerender(<EvidenceRecordView lang={lang} data={{...data,record:{...data.record,roshan_down:down}}} />);
      expect(container.textContent).toContain('30:57.2');
      expect(container.textContent).toContain(floor);
      if (event==='after_a_tower_fell') expect(container.querySelector('.ag-rec-head')?.textContent)
        .toContain(({zh:'未知',en:'unknown',ru:'неизвестно',es:'desconocido'})[lang]);
      rerender(<EvidenceRecordView lang={lang} data={data} />);
      expect(container.textContent).not.toContain('38:57.2');
    }
  });
});
