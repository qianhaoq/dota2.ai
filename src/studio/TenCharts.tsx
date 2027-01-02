import React from 'react';
import type { Lang } from './playback';
import {val,ten} from './tenCopy';

export function Metric({name,lang}:{name:'total'|'dealt'|'net';lang:Lang}) {
  return <svg width="16" height="16" viewBox="0 0 20 20" role="img" aria-label={ten(lang)(name)} fill="none">
    {name==='net'?<g stroke="#925916" strokeWidth="1.3" fill="#f4d279">
      <path d="M3 5v9c0 4.6 14 4.6 14 0V5"/><ellipse cx="10" cy="5" rx="7" ry="3"/>
      <path d="M3 9.5c0 4.3 14 4.3 14 0" fill="none"/></g>:name==='dealt'?<>
      <path d="m6 12 9-9 3-1-1 4-9 8Z" fill="#e68b61" stroke="#994c32" strokeLinejoin="round"/>
      <path d="m3 10 7 7m-4-3-4 4" stroke="#703624" strokeLinecap="round" strokeWidth="2"/></>:<>
      <path d="M10 2 3 5v4q0 6 7 9 7-3 7-9V5Z" fill="#9ac9dd" stroke="#245e7f" strokeWidth="1.5"/>
      <path d="M10 4v12q5-3 5-7V6Z" fill="#357897"/></>}
  </svg>;
}
export function Spark({series,limit,minutes,name,big=false}:{series?:(number|null)[]|null;limit:number;minutes:number;name:string;big?:boolean}) {
  if (!series?.some(x=>x!=null) || !(limit>0)) return <span className="tb-no-line"/>;
  const w=big?410:94,h=big?65:21;
  const span=Math.max(1,series.length-1,minutes);
  const chunks:string[][]=[];
  let group:string[]=[];
  series.forEach((n,i)=>{
    if (n==null || !Number.isFinite(n)) {group=[];return;}
    if (!group.length) chunks.push(group);
    group.push((w*i/span).toFixed(1)+','+(h-1-(h-2)*n/limit).toFixed(1));
  });
  return <svg viewBox={'0 0 '+w+' '+h} preserveAspectRatio="none" className="tb-spark" role="img" aria-label={name}>
    <title>{name}</title>
    {big && [1,2,3].map(n=><path key={n} d={'M0 '+h*n/4+'h'+w} stroke="currentColor" strokeOpacity=".16"/>)}
    {chunks.map((pts,i)=>{
      const joined=pts.join(' ');
      return <g key={i}>
        <polygon fill="currentColor" opacity=".14" points={pts[0].split(',')[0]+','+h+' '+joined+' '+pts.at(-1)!.split(',')[0]+','+h}/>
        <polyline fill="none" stroke="currentColor" strokeWidth={big?'1.8':'1.4'} vectorEffect="non-scaling-stroke" points={joined}/>
      </g>;
    })}
  </svg>;
}
export function Bar({name,lang,n,limit}:{name:'total'|'dealt';lang:Lang;n?:number|null;limit:number}) {
  const w=n==null||!limit?0:100*n/limit;
  return <div className={'tb-num tb-'+name} title={ten(lang)(name)+' · '+val(n)}>
    <Metric name={name} lang={lang}/><span className="tb-bar"><i style={{width:w+'%'}}/></span><strong>{val(n)}</strong>
  </div>;
}
