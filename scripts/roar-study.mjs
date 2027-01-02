/** QA-only development match. The study index never contains this match.
 * The scripted reader may select a returned example, never invent an id. */
export const ROAR_MATCH = 9184670298;
export function roarStudy(lang,messages) {
  const text=(en,zh,ru,es)=>({en,zh,ru,es}[lang]);
  const verdict=text('Before you Roar, check who can hit your target.','先看看谁能跟上，再决定吼谁。','Перед рёвом проверь, кто может бить твою цель.','Antes del rugido, fíjate en quién puede pegarle al objetivo.');
  const times=['20:15.7','22:40.1'];
  const play=(n,title,detail,fact)=>({clock:times[n-4].slice(0,5),title,detail,evidence:[{fact,refs:['cast:beastmaster:primal_roar:'+n]}]});
  const story=[
    play(4,
      text('Watch Primal Beast','看原始兽身边','Следи за Primal Beast','Mira a Primal Beast'),
      text('Pause here. Who besides you and your summons can reach Primal Beast before the stun ends?',
        '先停一下。原始兽醒来前，除了你和召唤物，还有谁能打到它？',
        'Стоп. Кто, кроме тебя и призванных существ, успеет ударить Primal Beast до конца оглушения?',
        'Pausa. Aparte de ti y tus invocaciones, ¿quién puede golpear a Primal Beast antes de que acabe el aturdimiento?'),
      text('At 20:15 you used Primal Roar on Primal Beast.','20:15 你对原始兽放了原始咆哮。','В 20:15 ты дал Primal Roar в Primal Beast.','A 20:15 usaste Rugido Primordial contra Primal Beast.')),
    play(5,
      text('Now follow Nature’s Prophet','这次盯住先知','Теперь следи за Фурионом','Ahora sigue a Nature’s Prophet'),
      text('Pause on Viper. Look at Nature’s Prophet and Enigma, then rewind to the last Roar. Which target was easier for your team to hit?',
        '这次吼的是毒龙。看先知和谜团的位置，再倒回上一波。哪次队友更容易跟上？',
        'Теперь цель — Viper. Посмотри на Фуриона и Энигму, затем вернись к прошлому рёву. Кого команде было проще бить?',
        'Ahora es Viper. Fíjate en Nature’s Prophet y Enigma, y vuelve al rugido anterior. ¿A quién podía golpear mejor tu equipo?'),
      text('At 22:40 you used Primal Roar on Viper. Nature’s Prophet and Enigma dealt damage during the stun.',
        '22:40 你吼住了冥界亚龙。眩晕期间，先知和谜团都打出了伤害。',
        'В 22:40 ты оглушил Viper рёвом. За это время Фурион и Энигма нанесли урон.',
        'A 22:40 aturdiste a Viper. Nature’s Prophet y Enigma hicieron daño durante el aturdimiento.')),
  ];
  const players=[
    ['furion',584,text('Pause on Wrath of Nature. Which lane needs the extra damage?',
      '自然之怒出手，先看看哪一路最需要先知补这一轮伤害。','Остановись на Wrath of Nature. На какой линии нужен урон Фуриона?',
      'Pausa en Ira de la Naturaleza. ¿En qué línea hace más falta ese daño?')],
    ['spirit_breaker',718,text('Who can follow Spirit Breaker when he uses Nether Strike on Riki?',
      '裂魂人把幽冥一击给了力丸，谁能跟上？','Кто продолжит атаку после Nether Strike по Riki?',
      '¿Quién puede seguir a Spirit Breaker tras Golpe Abisal sobre Riki?')],
    ['enigma',685,text('Freeze Black Hole. Who is close enough to help Enigma?',
      '黑洞一开，先看谁站在谜团旁边，能帮他把这波打完。','Поставь на паузу Black Hole. Кто рядом с Enigma и может помочь?',
      'Pausa en Agujero Negro. ¿Quién está cerca para ayudar a Enigma?')],
    ['puck',583,text('After Dream Coil, trace the way back for Puck.',
      '梦境缠绕放完，帕克准备从哪边退？','Как Puck может отойти после Dream Coil?',
      'Busca una ruta de salida para Puck tras Espiral de Sueños.')],
    ['beastmaster',806,text('Pause the Roar on Viper. Who can hit Viper immediately?',
      '兽王吼住冥界亚龙时，谁能马上打到他？','Остановись на рёве по Viper. Кто может сразу ударить по цели?',
      'Pausa el rugido sobre Viper. ¿Quién puede golpearlo de inmediato?')],
    ['viper',873,text('After Viper Strike on Nature’s Prophet, check the distance to an ally.',
      '冥界亚龙对先知放了蝮蛇突袭，接着看最近的队友在哪儿。','После Viper Strike по Фуриону проверь расстояние до союзника.',
      'Tras el ataque de Viper a Nature’s Prophet, fíjate en la distancia al aliado más cercano.')],
    ['ringmaster',895,text('Ringmaster chose Primal Beast. Watch where both heroes move next.',
      '百戏大王选了原始兽，接着看两人各往哪边走。','Ringmaster выбрал Primal Beast. Куда каждый из них пойдёт дальше?',
      'Ringmaster eligió a Primal Beast. Sigue el movimiento de ambos.')],
    ['riki',1144,text('Before Riki jumps on Enigma, pick a way out.',
      '力丸跳向谜团前，先给自己找条退路。','Как Riki сможет отойти после прыжка на Enigma?',
      'Antes de que Riki salte sobre Enigma, busca una salida.')],
    ['primal_beast',977,text('Primal Beast targets Nature’s Prophet. Which teammate can join in?',
      '原始兽捶住先知时，队里谁能接着打？','Primal Beast выбрал Фуриона. Кто из союзников подключится?',
      'Primal Beast elige a Nature’s Prophet. ¿Quién puede sumarse al ataque?')],
    ['witch_doctor',805,text('Stop when Witch Doctor casts Death Ward. Which enemy is nearest?',
      '死亡守卫放下时，离巫医最近的对手是谁？','В момент Death Ward кто из врагов ближе всех к Witch Doctor?',
      'Pausa cuando Witch Doctor lanza Guardián de la Muerte. ¿Qué rival está más cerca?')],
  ].map(([hero,index,text])=>({hero,ref:'log:cast:'+index,text}));
  const comparisons=[];
  const seen=new Set();
  for (const msg of messages) {
    if(msg.role!=='tool')continue;
    let result;
    try {result=JSON.parse(msg.content);} catch {continue;}
    if(result?.source!=='hero_study' || !result.complete)continue;
    const match_ref=story[result.at===1215.7 ? 0:1].evidence[0].refs[0];
    const hits=result.cases.filter(c=>!seen.has(c.match));
    const example=hits.find(c=>c.action==='beastmaster_primal_roar')??hits[0];
    if(example) {
      comparisons.push({match_ref,case_id:example.id});
      seen.add(example.match);
    }
  }
  return {
    calls:()=>[{name:'ability_audit',id:'roars',args:{hero:'beastmaster',ability:'primal_roar'}},
      ...times.map((at,i)=>({name:'match_baselines',id:'examples'+i,args:{kind:'situations',hero:'beastmaster',at}}))],
    review:{verdict,story,players,comparisons,watch:story.map((s,i)=>({ref:s.evidence[0].refs[0],
      ally:i?'furion':'puck',enemy:i?'viper':'primal_beast'})),highlights:[],findings:[],blind_spots:[],
      game_plan:{main_reason:'team_play',why:verdict,evidence:story[1].evidence}},
  };
}
