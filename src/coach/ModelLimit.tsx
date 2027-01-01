import React, {useEffect, useState} from 'react';
import type {Lang} from './ui';
import {useDota2AiRuntime} from '../runtime/dota2aiRuntime';

type Cause = 'personal'|'shared'|'site'|'key';
export type Limit = { cause: Cause; until?: number };
export type LimitScope = 'review'|'question'|'team'|'player';

/** A server deadline is a chance to retry. No request or new bill at expiry. */
export function modelLimit(code?:string|null, seconds?:number, now=Date.now()): Limit|undefined {
  const cause = code==='caller_daily_cap' ? 'personal' : code==='daily_cap' ? 'shared' :
    code==='model_out_of_credit' ? 'site' : code==='byok_insufficient_balance' ? 'key' : null;
  if(!cause) return;
  const known = cause!=='key' && typeof seconds==='number' && Number.isFinite(seconds) && seconds>0 && seconds<=86400;
  return known ? {cause, until:now+Math.ceil(seconds*1000)} : {cause};
}

const text = {
  personal: {
    review: {en:"You've used today's free reviews.",zh:'今天的免费复盘次数已用完。',ru:'Вы использовали все бесплатные разборы на сегодня.',es:'Ya usaste tus análisis gratuitos de hoy.'},
    question: {en:"You've used today's free questions.",zh:'今天的免费提问次数已用完。',ru:'Вы задали все бесплатные вопросы на сегодня.',es:'Ya usaste tus preguntas gratuitas de hoy.'},
    player: {en:"You've used today's free player analyses.",zh:'今天的免费玩家分析次数已用完。',ru:'Вы использовали все бесплатные разборы игрока на сегодня.',es:'Ya usaste tus análisis de jugador gratuitos de hoy.'},
    team: {en:"You've used today's free team reviews.",zh:'今天的免费组队复盘次数已用完。',ru:'Вы использовали все бесплатные разборы команды на сегодня.',es:'Ya usaste tus análisis de equipo gratuitos de hoy.'},
  },
  shared: {
    review: {en:"Today's free reviews are used up sitewide.",zh:'今天全站的免费复盘名额已用完。',ru:'На сайте закончились бесплатные разборы на сегодня.',es:'Se agotaron los análisis gratuitos de hoy en el sitio.'},
    question: {en:"Today's free questions are used up sitewide.",zh:'今天全站的免费提问名额已用完。',ru:'На сайте закончились бесплатные вопросы на сегодня.',es:'Se agotaron las preguntas gratuitas de hoy en el sitio.'},
    player: {en:"Today's free player analyses are used up sitewide.",zh:'今天全站的免费玩家分析名额已用完。',ru:'Сегодня на сайте закончились бесплатные разборы игрока.',es:'Se agotaron los análisis gratuitos de jugador de hoy en el sitio.'},
    team: {en:"Today's free team reviews are used up sitewide.",zh:'今天全站的免费组队复盘名额已用完。',ru:'Сегодня на сайте закончились бесплатные разборы команд.',es:'Se agotaron los análisis de equipo gratuitos de hoy en el sitio.'},
  },
  site: {en:"The site's model has insufficient credit.",zh:'网站的模型额度暂时不足。',ru:'У модели сайта недостаточно средств.',es:'El modelo del sitio no tiene saldo suficiente.'},
  key: {en:'Your model account is out of credit. Top it up or switch models.',zh:'你的模型账户余额不足。可以充值或换个模型。',ru:'На вашем счёте недостаточно средств. Пополните баланс или смените модель.',es:'Tu cuenta del modelo no tiene saldo. Recárgala o cambia de modelo.'},
  again:{en:'Try again now.',zh:'现在可以再试了。',ru:'Можно попробовать снова.',es:'Ya puedes reintentarlo.'},
  later:{en:'Try again later.',zh:'请稍后再试。',ru:'Попробуйте позже.',es:'Vuelve a intentarlo más tarde.'},
  when:{en:'Try again around {time} (local time).',zh:'当地时间 {time} 左右可再试。',ru:'Повторите попытку примерно в это время — {time} (местное время).',es:'Vuelve a intentarlo el {time} (hora local aprox.).'},
};
const locales = {en:'en-US',zh:'zh-CN',ru:'ru-RU',es:'es-ES'};

export function limitText(l:Limit, scope:LimitScope, lang:Lang){
  return l.cause==='site'||l.cause==='key' ? text[l.cause][lang] : text[l.cause][scope][lang];
}

function deadlineLabel(until:number, lang:Lang){
  // Format the actual instant. UTC resets can be *today* for the reader.
  const date = new Date(until);
  return new Intl.DateTimeFormat(locales[lang],{
    month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
    ...(date.getSeconds()>2 ? {second:'2-digit'} : {}),
  }).format(date);
}

/** Display one short reason and one action. No ticking live region. */
export function LimitNotice({limit,scope,lang}:{limit:Limit;scope:LimitScope;lang:Lang}){
  const local=useDota2AiRuntime().surface==='dsh' && limit.cause==='site';
  const {until,cause}=local ? {cause:'key',until:undefined} : limit;
  const [,rerender]=useState(0);
  const expired=until!=null && until<=Date.now();
  useEffect(()=>{
    if(until==null || expired)return;
    const refresh=()=>rerender(n=>n+1);
    const id=setTimeout(refresh,Math.max(0,until-Date.now())+25);
    window.addEventListener('pageshow',refresh);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{
      clearTimeout(id);
      window.removeEventListener('pageshow',refresh);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[until,expired]);
  const [before,after]=text.when[lang].split('{time}');
  return <div className="om-limit" role="alert">
    <strong>{expired?text.again[lang]:local?text.key[lang]:limitText(limit,scope,lang)}</strong>
    {!expired && cause!=='key' && <span>{until==null ? text.later[lang] : <>
      {before}<time dateTime={new Date(until).toISOString()}>{deadlineLabel(until,lang)}</time>{after}
    </>}</span>}
  </div>;
}
