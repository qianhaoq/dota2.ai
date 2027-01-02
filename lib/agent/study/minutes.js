/**
 * Each row is one period, not cumulative. Row 0 includes rewards before the
 * horn. Row k covers [(k-1)*60, k*60). Use a stable set of laners throughout
 * and count what they earned anywhere, just as lane_report does. The seven
 * columns are GOLD_SOURCES in order. No scores enter similarity ranking.
 */
import {GOLD_SOURCES} from '../goldSources.js';

export function minuteBalance(development){
  const {ledger,roster}=development??{};
  const {members,primary,at,differential}=ledger??{};
  if(!members?.length||differential?.length!==10||at?.length!==2||
     !['ally','enemy'].every(side=>members.some(i=>roster?.[i]?.[1]===side)))return null;
  const result=Array.from({length:11},()=>GOLD_SOURCES.map(()=>0));
  const cumulative=[GOLD_SOURCES.map(()=>0),GOLD_SOURCES.map(()=>0)];
  for(let m=0;m<=10;m++){
    for(const i of members){
      const sign=roster?.[i]?.[1]==='ally'?1:roster?.[i]?.[1]==='enemy'?-1:null;
      const p=primary?.[i]?.minutes?.[m];
      if(!sign||p?.length!==GOLD_SOURCES.length)return null;
      for(let j=0;j<GOLD_SOURCES.length;j++){
        if(!Number.isSafeInteger(p[j])||p[j]<0)return null;
        result[m][j]+=p[j]*sign;
        cumulative[sign===1?0:1][j]+=p[j];
      }
    }
    const net=cumulative[0].reduce((v,n,j)=>v+n-cumulative[1][j],0);
    if(m&&net!==differential[m-1])return null;
    if((m===5||m===10)&&cumulative.some((side,i)=>
      side.some((v,j)=>v!==at[m/5-1]?.[i]?.[j])))return null;
  }
  return result;
}
