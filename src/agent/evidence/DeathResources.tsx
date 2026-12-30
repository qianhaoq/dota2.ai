import React from 'react';
import type { EvidenceRecord } from '../api';
import type { Lang } from './shared';

const isTime = (s:unknown):s is string => typeof s==='string' && /^-?\d{1,4}:[0-5]\d$/.test(s);
const positive = (n:unknown):n is number => typeof n==='number' && Number.isFinite(n) && n>0;

// The same trace facts appear in a free replay and the coach's evidence.
// Distinguish a logged press from a running timer, and sampled mana from
// a statement about the entire interval between two casts.
export function DeathResources({data,lang}:{data:EvidenceRecord;lang:Lang}) {
  const r=data.record;
  if (data.kind!=='death' || !r || !isTime(r.clock)) return null;
  const lines:React.ReactNode[]=[];
  const name=(key:string)=>data.names?.[key];
  const fmt=(n:number)=>n.toLocaleString(lang,{maximumFractionDigits:1});
  for (const row of Array.isArray(r.charge_item_cooldowns) ? r.charge_item_cooldowns : []) {
    const item=name(row?.item);
    if (!item || !positive(row.charges) || !positive(row.cooldown_left_at_death)) continue;
    const used=isTime(row.last_use_in_window);
    const count=fmt(row.charges), seconds=fmt(row.cooldown_left_at_death);
    const line={
      zh:<>{used?'按过':''}{item}。阵亡时有 {count} 层，冷却还剩 <b>{seconds} 秒</b>。</>,
      en:<>{used?'Used ':''}{item}. At death, {count} {row.charges===1?'charge':'charges'} and <b>{seconds}s</b> left on cooldown.</>,
      ru:<>{used?'Применение ':''}{item}. На момент смерти зарядов {count}, до готовности <b>{seconds} с</b>.</>,
      es:<>{used?'Uso de ':''}{item}. Al morir, {count} {row.charges===1?'carga':'cargas'} y <b>{seconds} s</b> de recarga pendientes.</>,
    }[lang];
    lines.push(<p key={row.item}><time>{used?row.last_use_in_window:r.clock}</time> {line}</p>);
  }

  const cast=r.after_last_cast, costs=cast?.costs_above_sampled_mana;
  if (isTime(cast?.clock) && name(cast.ability) && positive(cast.mana_cost) &&
      isTime(cast.first_sample) && isTime(cast.last_sample) &&
      Number.isFinite(cast.peak_sampled_mana) && cast.peak_sampled_mana>=0 && Array.isArray(costs)) {
    const groups=new Map<number,string[]>();
    for(const c of costs) {
      const ability=name(c?.ability), min=c?.min_mana_cost;
      if (ability && positive(min) && min>cast.peak_sampled_mana) groups.set(min,[...(groups.get(min) ?? []),ability]);
    }
    if (groups.size) {
      const range=cast.first_sample===cast.last_sample?cast.first_sample:cast.first_sample+'–'+cast.last_sample;
      const high=fmt(cast.peak_sampled_mana);
      const spell=name(cast.ability), cost=fmt(cast.mana_cost);
      const list=new Intl.ListFormat(lang);
      const need=Array.from(groups,([n,keys])=>{
        const skills=list.format(keys), min=fmt(n);
        return {
          zh:skills+'最少也要 '+min+' 蓝',
          en:skills+' needed at least '+min+(keys.length===1?'':' each'),
          ru:'Для '+skills+' нужно минимум '+min,
          es:skills+(keys.length===1?' requería ':' requerían ')+ 'al menos '+min+(keys.length===1?'':' cada uno'),
        }[lang];
      }).join(lang==='zh'?'，':'. ');
      const line={
        zh:<>放了{spell}（{cost} 蓝）。{range} 最高录到 <b>{high} 蓝</b>，{need}。</>,
        en:<>{spell} ({cost} mana). Highest mana recorded at {range} was <b>{high}</b>. {need}.</>,
        ru:<>{spell} ({cost} маны). За {range} максимум по замерам <b>{high} маны</b>. {need}.</>,
        es:<>{spell} ({cost} de maná). El máximo registrado en {range} fue de <b>{high} de maná</b>. {need}.</>,
      }[lang];
      lines.push(<p key="cast"><time>{cast.clock}</time> {line}</p>);
    }
  }
  return lines.length?<div className="ag-death-resources">{lines}</div>:null;
}
