import React from 'react';
import {T, type EvidenceRenderCtx} from './shared';

const copy = {
  title: {en:'Decision frame',zh:'决定前的局面',ru:'В момент выбора',es:'Al decidir'},
  mana: {en:'Mana',zh:'蓝量',ru:'Мана',es:'Maná'},
  cd: {en:'Ultimate cooldown',zh:'大招冷却',ru:'Перезарядка ульта',es:'Recarga de la definitiva'},
  note: {
    en:'Whole-second sample. Distance and cooldown alone cannot establish a cast. A dash means unknown or inapplicable.',
    zh:'这里按整秒采样。仅凭距离和冷却，无法确认能否出手。横线表示未知或不适用。',
    ru:'Срез на целой секунде. Дальность и откат не гарантируют возможность применить способность. Прочерк означает отсутствие данных или неприменимость.',
    es:'Muestra del segundo entero. Distancia y recarga no garantizan que se pueda lanzar. El guion indica que se desconoce o no se aplica.',
  },
  waves: {
    en:'Lane creeps · ours / theirs', zh:'线上小兵 · 我方 / 敌方',
    ru:'Крипы на линии · наши / враги', es:'Creeps en línea · aliados / enemigos',
  },
  half: {
    my_team_half:{en:'Our half',zh:'我方半场',ru:'Наша половина',es:'Nuestro lado'},
    river:{en:'River',zh:'河道',ru:'Река',es:'Río'},
    enemy_half:{en:'Their half',zh:'敌方半场',ru:'Вражеская половина',es:'Su lado'},
  },
};

/** This ref deliberately contains no "doing" window, observed respawn, or
 * blanket 'ready'. A sampled cooldown of zero is still just a timer. */
export function DecisionFrame({r,lang,t,N,clockLink,data}:Omit<EvidenceRenderCtx,'doingOf'>) {
  const owners=[r.hero,...(r.focus!==r.hero?[r.focus]:[])];
  const positions=[r.positions_from_hero,r.positions_from_focus];
  const lanes=Object.keys(T.lane).filter(l=>r.observed_wave_fronts?.[l]);
  const known=data.subject_side!==null;
  return <div className="ag-rec">
    <p className="ag-rec-head"><b>{clockLink && !r.clock.startsWith('-') ? clockLink(r.clock,{sample:true}) : r.clock}</b> · {t(copy.title)}</p>
    <div className="ag-lane-scroll" tabIndex={0}>
      <table className="ag-lane">
        <thead><tr>
          <th scope="col">{T.stateCols[lang][0]}</th>
          {owners.map(h=><th scope="col" key={h}>{t(T.fromHero).replace('{hero}',N(h))}</th>)}
          <th scope="col">{T.stateCols[lang][2]}</th>
          <th scope="col">{T.stateCols[lang][3]}</th><th scope="col">{t(copy.mana)}</th>
          <th scope="col">{t(copy.cd)}</th>
        </tr></thead>
        <tbody>{(['my_team','enemy'] as const).map(side=>(r[side]?.heroes ?? []).map((h:any,i:number)=>
          <tr key={side+i} className={known ? side==='enemy'?'is-enemy':'is-ally' : undefined}>
            <th scope="row">{N(h.hero)}
              {h.alive===false && <> · {t(T.doing.dead)}</>}
              {h.control_flags?.map((k:string)=>T.controlKind[k] && <span className="ag-chip is-warn" key={k}>{t(T.controlKind[k])}</span>)}
            </th>
            {owners.map((key,n)=><td key={key}>{positions[n]?.distance?.[h.hero] ?? '–'}</td>)}
            <td>{h.level ?? '–'}</td><td>{h.hp ?? '–'}</td><td>{h.mana ?? '–'}</td>
            <td>{h.ultimates?.length ? h.ultimates.map((u:any)=><div key={u.ability}>
              {N(u.ability)} {u.cooldown_left==null ? '–' : u.cooldown_left+t(T.sec)}
            </div>) : '–'}</td>
          </tr>))}</tbody>
      </table>
    </div>
    {known && lanes.length>0 && <div className="ag-rec-line">
      <span>{t(copy.waves)}</span>
      {lanes.map(lane=>{
        const row=r.observed_wave_fronts[lane];
        const flip=data.subject_side==='enemy';
        const a=flip ? row.enemy_creeps : row.my_creeps;
        const b=flip ? row.my_creeps : row.enemy_creeps;
        const half=row.half==='river'?'river':(row.half==='my_team_half')!==flip?'my_team_half':'enemy_half';
        return <span key={lane} className="ag-chip">{t(T.lane[lane])} · {t(copy.half[half])} · {a ?? '–'} / {b ?? '–'}</span>;
      })}
    </div>}
    <p className="ag-rec-note">{t(copy.note)}</p>
  </div>;
}
