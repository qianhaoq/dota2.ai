/** Local QA session for the ten-player board. All evidence comes through
 * the same trace tools and verifier as an ordinary remote completion. */
export const TIDE_MATCH=9091400302;
export function tideStudy(lang) {
  const text=(en,zh,ru,es)=>({en,zh,ru,es}[lang]);
  const verdict=text('Before you Ravage, check who can follow up.','先看谁能接应帕吉，再决定什么时候放毁灭。','Перед Ravage проверь, кто сможет продолжить атаку.','Antes de Devastar, mira quién puede seguirte.');
  const play=(clock,n,title,detail,fact)=>({clock,title,detail,evidence:[{refs:['cast:tidehunter:ravage:'+n],fact}]});
  const story=[
    play('22:17',4,
      text('Follow Pudge','盯住帕吉','Следи за Pudge','Fíjate en Pudge'),
      text('Pause when you cast. Follow Pudge until he gets the kill.','先停在你出手这帧，再看帕吉怎么接上。','Остановись на применении и проследи за Pudge до убийства.','Pausa al lanzar y sigue a Pudge hasta la baja.'),
      text('You cast Ravage at 22:17. Pudge killed Hoodwink at 22:25.','22:17 你放了毁灭。22:25 帕吉击杀森海飞霞。','В 22:17 ты дал Ravage. В 22:25 Pudge убил Hoodwink.','Lanzaste Devastar a 22:17. Pudge mató a Hoodwink a 22:25.')),
    play('29:01',6,
      text('Who can help Pudge?','谁能接应帕吉？','Кто поможет Pudge?','¿Quién puede ayudar a Pudge?'),
      text('Watch Ursa. Before you commit, check who can keep hitting with Pudge.','先看熊战士的位置。你按下毁灭前，谁能跟帕吉一起打？','Посмотри на Ursa. Кто сможет бить вместе с Pudge, когда ты дашь Ravage?','Mira a Ursa. ¿Quién puede atacar con Pudge cuando lances Devastar?'),
      text('You cast Ravage at 29:01. Ursa killed Pudge at 29:04.','29:01 你放了毁灭。29:04 熊战士击杀帕吉。','В 29:01 ты дал Ravage. В 29:04 Ursa убил Pudge.','Lanzaste Devastar a 29:01. Ursa mató a Pudge a 29:04.')),
  ];
  const players=[
    ['tidehunter','cast:1156',text('Freeze Ravage. Who can keep attacking with Pudge?', '毁灭出手时，谁能跟帕吉一起打？','Остановись на Ravage. Кто может бить вместе с Pudge?','Pausa en Devastar. ¿Quién puede pegar junto a Pudge?')],
    ['shadow_shaman','cast:1159',text('Follow the Serpent Wards. Which exit matters here?', '看群蛇守卫落下时，封哪条退路最有用？','Куда перекрыть отход змейками?','¿Qué salida conviene cerrar con las serpientes?')],
    ['warlock','cast:1175',text('Pause on the golem. Who is still close enough to help?', '地狱火落地时，还有谁在身边能跟伤害？','Кто рядом и готов помочь в момент призыва голема?','Cuando cae el gólem, ¿quién queda cerca para atacar?')],
    ['pudge','death:47',text('After killing Hoodwink, where can Pudge pull back?', '击杀森海飞霞后，帕吉往哪边撤能跟队友会合？','После убийства Hoodwink куда отойти Pudge, чтобы встретить союзников?','Tras matar a Hoodwink, ¿por dónde puede volver Pudge con su equipo?')],
    ['spectre','cast:1163',text('Pause on Haunt. Which ally can follow Spectre in?', '鬼影重重一开，谁能跟幽鬼一起进场？','Кто может зайти в драку вместе со Spectre под Haunt?','Al usar Haunt, ¿quién puede entrar junto a Spectre?')],
    ['ursa','item_use:524',text('Watch the first step after Blink. Who is in reach?', '跳刀用完先看落点，熊战士能马上打到谁？','Кого Ursa может достать сразу после прыжка?','¿A quién puede alcanzar Ursa justo después del salto?')],
    ['skywrath_mage','item_use:697',text('Pause at the Smoke. Which ally can move first?', '雾开了。看天怒身边，谁能先动手？','Кто рядом со Skywrath Mage готов начать после смока?','Al usar el humo, ¿qué aliado puede iniciar?')],
    ['hoodwink','cast:305',text('Watch the line of retreat after Sharpshooter.', '一箭穿心放完，森海飞霞往哪退？','Посмотри, куда Hoodwink отходит после Sharpshooter.','Mira la retirada de Hoodwink después de Sharpshooter.')],
    ['weaver','cast:1180',text('Compare Weaver’s position and health before and after Time Lapse.', '把时光倒流前后两帧放一起看，蚂蚁的血量和位置怎么变了？','Сравни здоровье и позицию Weaver до и после Time Lapse.','Compara la vida y la posición de Weaver antes y después de Time Lapse.')],
    ['dawnbreaker','death:48',text('After Shadow Shaman falls, which hero can Dawnbreaker turn to?', '暗影萨满倒下，破晓辰星接着该盯谁？','На кого переключиться Dawnbreaker после смерти Shadow Shaman?','Al caer Shadow Shaman, ¿a quién debe buscar Dawnbreaker?')],
  ].map(([hero,ref,text])=>({hero,ref:'log:'+ref,text}));
  return {calls:()=>[{name:'ability_audit',id:'ravage',args:{hero:'tidehunter',ability:'ravage'}}],
    review:{verdict,story,players,watch:[{ref:story[1].evidence[0].refs[0],ally:'pudge',enemy:'ursa'}],
      highlights:[],findings:[],blind_spots:[],game_plan:{main_reason:'team_play',why:verdict,evidence:story[1].evidence}}};
}
