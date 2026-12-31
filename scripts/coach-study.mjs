/**
 * Optional, deterministic QA walk-through for two recorded games. Not a provider.
 * Run through the actual tool loop and verifier. The product never imports
 * these example judgments, nor do they enter the prompt or evaluation inputs.
 */
import { laneStudy, LANE_MATCH } from './coach-lane-study.mjs';

// Keep a follow-up inside its own evidence window even when two pauses are seconds apart.
const calls = (hero,sections) => {
  const q = (from,to,kinds) => ['replay_query',{mode:'log',from,to,kinds}];
  const state = at => ['game_state',{hero,at}];
  const distance = (against,from,to)=>['replay_query',{mode:'distance',hero:'beastmaster',against,from,to}];
  const read = {
    lane:[distance('undying',34,35),distance('undying',279,280),q(276,287,['cast','death'])],
    push:[q(1080,1190,['building'])],
    tower:[state(1506),q(1504,1506,['building']),distance('skywrath_mage',1506,1519)],
    cover:[q(1519,1527,['cast','effect','death']),q(1522,1527,['damage']),q(1527,1531,['death'])],
    jump:[q(1641,1654,['cast','item_use','death','effect'])],
    exit:[state(1658),q(1658,1669,['cast','effect','death']),
      ['replay_query',{mode:'distance',hero:'sven',against:'necrolyte',from:1658,to:1667}]],
    caught:[state(1829),q(1822,1849,['cast','item_use','death','effect'])],
    save:[state(1825),q(1825,1827,['damage']),distance('skywrath_mage',1826,1832)],
    pick:[state(2006),q(2006,2021,['cast','death','item_use'])],
    gear:[state(2156),distance('phantom_assassin',2156,2163),
      q(2155,2166,['cast','item_use','death','effect']),
      ['item_analysis',{hero:'beastmaster'}], ['item_analysis',{hero:'beastmaster',mode:'timeline'}]],
    late:[state(2350),q(2350,2362,['cast','effect','death','item_use'])],
    roar:[['ability_audit',{hero:'beastmaster',ability:'primal_roar'}]],
    end:[state(2515),q(2515,2518,['cast','effect','death']),distance('phantom_assassin',2515,2516)],
  };
  const full=hero==='sven'?['exit','caught']:hero==='beastmaster'?Object.keys(read).filter(s=>s!=='exit'):['caught'];
  return (sections??full).flatMap(section=>read[section])
    .map(([name,args],i)=>({name,args,id:'read'+i}));
};

export function studyReview(lang, hero = 'beastmaster') {
  const speak = (...a)=>a[['zh','en','ru','es'].indexOf(lang)];
  const cite = (refs,...fact)=>({ refs,fact:speak(...fact) });
  const state = at=>'state:'+hero+':'+at;
  const tower = cite([state(1506),'log:building:5'],
    '25:06，上路二塔刚掉。斯温在下，天怒大招还在冷却。',
    '25:06, top tier two has just fallen. Sven is bottom and Mystic Flare is on cooldown.',
    '25:06. Верхняя Т2 упала, Свен внизу, ульт Ская на перезарядке.',
    '25:06. Acaba de caer la segunda torre de arriba. Sven está abajo y Skywrath no tiene la ulti.');
  const split = cite(['distance:beastmaster:skywrath_mage:1506-1519','log:death:51','log:death:53'],
    '天怒离你从 540 码拉到 3828 码。尸王和你先后阵亡。',
    'The gap to Sky went from 540 to 3828. Undying died, then you did.',
    'До Ская было 540, стало 3828. Сначала погиб Зомби, потом ты.',
    'La distancia a Sky pasó de 540 a 3828. Murió Undying y luego tú.');
  const scythe = cite(['log:cast:1011','log:damage:5301','log:damage:5320'],
    '死灵法的镰刀打了尸王 786。25:25 兽王还在平砍斧王。',
    'Reaper’s Scythe hit Undying for 786. Beastmaster was still hitting Axe at 25:25.',
    'Коса нанесла Зомби 786 урона. В 25:25 Бистмастер всё ещё бил Акса.',
    'La Guadaña hizo 786 de daño a Undying. En 25:25 Beastmaster seguía pegando a Axe.');
  const check = cite(['log:cast:1001','log:cast:1002','log:effect:180'],
    '小仙女先放恐吓，兽王吼住斧王，恐惧随后才生效。',
    'Willow cast Terrorize, Beastmaster roared Axe and the fear landed afterwards.',
    'Фея дала Террор, Бистмастер оглушил Акса рёвом, затем сработал страх.',
    'Willow lanzó Terror, Beastmaster rugió a Axe y luego entró el miedo.');
  const catchUp = cite(['log:item_use:708','log:item_use:711','log:cast:1081'],
    '27:21 斯温开始传送，27:26 天怒交阿托斯，27:27 兽王吼幻刺。',
    'Sven started his TP at 27:21, Sky used Atos at 27:26, Beastmaster roared PA at 27:27.',
    'В 27:21 Свен нажал телепорт, в 27:26 Скай дал Атос, в 27:27 Бистмастер дал рёв в Фантомку.',
    'Sven inició el TP en 27:21, Sky usó Atos en 27:26 y Beastmaster rugió a PA en 27:27.');
  const follow = cite(['log:cast:1091','log:item_use:722','log:death:55'],
    '幻刺先跳到天怒身上，斯温才跳进来。天怒阵亡。',
    'PA jumped Sky before Sven blinked in. Sky died.',
    'Фантомка прыгнула на Ская до блинка Свена. Скай погиб.',
    'PA saltó a Sky antes de que Sven entrara con Daga. Sky murió.');
  const axe = cite(['log:cast:1349','log:cast:1356','log:death:69'],
    '33:27 兽王吼斧王。33:30 天怒开大，33:31 击杀斧王。',
    'Beastmaster roared Axe at 33:27. Sky cast Mystic Flare at 33:30 and killed Axe at 33:31.',
    'Бистмастер дал рёв в Акса в 33:27. Скай дал ульт в 33:30 и убил Акса в 33:31.',
    'Beastmaster rugió a Axe en 33:27. Sky usó la ulti en 33:30 y mató a Axe en 33:31.');
  const comeback = cite(['log:death:70','log:death:71','log:death:72'],
    '死灵法、剧毒也倒了。幻刺随后击杀斯温。',
    'Necrophos and Veno fell too. PA then killed Sven.',
    'Следом погибли Некрофос и Веномансер. Фантомка убила Свена.',
    'También cayeron Necrophos y Veno. PA mató a Sven después.');
  const hammer = cite([state(2350),'log:cast:1606','log:effect:322'],
    '39:10 斯温的黑皇杖没好，天怒还没活。斯温锤晕斧王。',
    'At 39:10 Sven had BKB on cooldown and Sky was dead. Sven stunned Axe with Storm Hammer.',
    'В 39:10 БКБ Свена на перезарядке, Скай ещё мёртв. Свен оглушил Акса молотом.',
    'En 39:10 Sven tenía BKB en recarga y Sky seguía muerto. Sven aturdió a Axe con el martillo.');
  const dive = cite(['log:cast:1610','log:cast:1613','log:death:83'],
    '兽王吼斧王，幻刺跳斯温，斯温阵亡。',
    'Beastmaster roared Axe. PA jumped Sven and killed him.',
    'Бистмастер дал рёв в Акса. Фантомка прыгнула на Свена и убила его.',
    'Beastmaster rugió a Axe. PA saltó a Sven y lo mató.');
  const clash = cite([state(2515),'log:cast:1742','log:effect:358'],
    '41:55 兽王大招就绪，幻刺跳兽王。41:56 兽王吃到重击。',
    'Roar was ready at 41:55 when PA jumped Beastmaster. He was bashed at 41:56.',
    'В 41:55 рёв был готов, Фантомка прыгнула на Бистмастера. В 41:56 прошёл баш.',
    'El rugido estaba listo en 41:55 cuando PA saltó a Beastmaster. En 41:56 lo aturdió.');
  const commit = cite([state(1825),'log:cast:1242','log:damage:6255'],
    '死灵法还在恐惧。兽王接吼。斯温被沉默，平砍照样打出了 879。',
    'Necrophos was feared. Beastmaster followed with Roar. Sven dealt 879 with attacks despite the silence.',
    'Некрофос под страхом. Бистмастер дал рёв. Свен даже под безмолвием нанёс 879 урона с руки.',
    'Necrophos tenía miedo. Beastmaster encadenó el rugido. Aun silenciado, Sven hizo 879 con ataques.');
  const spread = cite(['log:death:60','distance:beastmaster:skywrath_mage:1826-1832'],
    '斯温击杀死灵法。30:26 兽王离天怒 929 码，30:29 拉到 1343 码。',
    'Sven killed Necrophos. The gap from Beastmaster to Sky grew from 929 at 30:26 to 1343 at 30:29.',
    'Свен убил Некрофоса. В 30:26 от Бистмастера до Ская было 929, в 30:29 уже 1343.',
    'Sven mató a Necrophos. De 30:26 a 30:29 la distancia entre Beastmaster y Sky pasó de 929 a 1343.');
  const caught = cite([state(1829),'log:effect:235','log:death:61'],
    '剧毒倒下前，斧王已经吼住斯温。30:29 兽王大招还在冷却。',
    'Axe caught Sven in Call before Veno died. Roar was on cooldown at 30:29.',
    'Акс поймал Свена в агр ещё до гибели Веномансера. В 30:29 рёв на перезарядке.',
    'Axe provocó a Sven antes de que muriera Veno. En 30:29 el rugido seguía en recarga.');
  const turn = cite(['log:cast:1253','log:death:62','log:death:63'],
    '幻刺先跳到天怒脸上。斯温杀了斧王，幻刺杀了天怒。',
    'PA jumped Sky. Sven killed Axe, then PA killed Sky.',
    'Фантомка прыгнула на Ская. Свен убил Акса, а Фантомка убила Ская.',
    'PA saltó a Sky. Sven mató a Axe y después PA mató a Sky.');
  const bkb = cite(['log:death:63','log:item_use:818','log:death:64'],
    '幻刺先杀天怒，再开黑皇杖，接着杀了斯温。',
    'PA killed Sky, used Black King Bar and killed Sven.',
    'Фантомка убила Ская, прожала БКБ и убила Свена.',
    'PA mató a Sky, activó la Vara del Rey Negro y mató a Sven.');
  const pierce = cite(['log:item_use:712','cast:beastmaster:primal_roar:6','log:cast:1081'],
    '27:27 幻刺开了黑皇杖，原始咆哮照样晕住了她。',
    'At 27:27 Primal Roar stunned PA through Black King Bar.',
    'В 27:27 рёв оглушил Фантомку сквозь БКБ.',
    'En 27:27 el rugido aturdió a PA incluso con la Vara del Rey Negro activa.');
  // A short reverse-angle rehearsal for the other nine seats. Never
  // relabel the player's loss and choices as those of an opponent.
  if (hero!=='beastmaster') {
    const other = ['axe','phantom_assassin','necrolyte','venomancer','mirana'].includes(hero);
    const title=other?speak('兽王交吼了，先切谁？','Roar is down. Who goes first?',
      'Рёв потрачен. В кого прыгать?','Ya gastaron el rugido. ¿A quién saltar?'):
      speak('斯温被吼，谁接天怒？','Sven is taunted. Who covers Sky?',
        'Свен в агре. Кто прикроет Ская?','Sven está provocado. ¿Quién cubre a Sky?');
    const detail=other?speak('兽王没吼，斧王又吼住了斯温。幻刺先切天怒，再回头打斯温，少挨一轮法术。注意，幻刺跳的时候，斧王还没死。',
      'Roar is down and Axe has tied Sven up. PA can cut out Sky before turning on Sven. Watch the jump. It comes before Axe dies.',
      'Рёва нет, Акс связал Свена. Фантомка может сначала убрать Ская, а потом бить Свена. Она прыгает ещё до смерти Акса.',
      'Sin rugido y con Sven ocupado por Axe, PA puede ir primero por Sky y luego por Sven. El salto llega antes de que caiga Axe.'):
      speak('斯温被斧王吼住，没法立刻回头。兽王一交大就该报“没吼了，天怒靠我”。等斧王倒了，幻刺已经跳到天怒脸上。',
      'Call stops Sven from turning. As soon as Roar is spent, Beastmaster can say “No Roar. Sky, stay close.” PA is on Sky before Axe dies.',
      'Свен в агре и не может развернуться. Бистмастеру сразу после ульта стоит сказать «Рёва нет, Скай, ко мне». К смерти Акса Фантомка уже на Скае.',
      'Sven no puede volver mientras dure la provocación. Al gastar el rugido, Beastmaster puede avisar «Sin rugido. Sky, quédate conmigo». PA ya está encima de Sky cuando cae Axe.');
    if(hero==='sven'){
      const call=speak('幻刺死了，还要接尸王吗？','PA is dead. Go back for Undying?',
        'Фантомка мертва. Спасать Зомби?','Murió PA. ¿Vuelves por Undying?');
      const trade=cite(['log:death:56',state(1658),'log:cast:1109'],
        '幻刺倒下时斯温还有 94% 血。死灵法随后给尸王镰刀。',
        'Sven had 94% HP as PA fell. Necrophos then used Scythe on Undying.',
        'Когда упала Фантомка, у Свена было 94% здоровья. Потом Некрофос дал косу в Зомби.',
        'Sven tenía un 94% de vida al morir PA. Después Necrophos usó la Guadaña en Undying.');
      const hit=cite(['log:effect:211','log:effect:212','log:death:58'],
        '斯温晕住剧毒和死灵法，随后被斧王击杀。',
        'Sven stunned Veno and Necrophos. Axe then killed Sven.',
        'Свен оглушил Веника и Некрофоса. Затем Акс убил Свена.',
        'Sven aturdió a Venomancer y a Necrophos. Después Axe mató a Sven.');
      const chase=cite(['distance:sven:necrolyte:1658-1667','log:death:57','log:effect:214'],
        '斯温和死灵法先贴近，再拉开。尸王阵亡，斯温被斧王吼住。',
        'Sven closed on Necrophos and pulled away. Undying died and Axe caught Sven in Call.',
        'Свен сблизился с Некрофосом и отошёл. Зомби погиб, Акс поймал Свена в агр.',
        'Sven se acercó a Necrophos y se alejó. Undying murió y Axe provocó a Sven.');
      const decision=speak('可以扔锤接人。你这锤晕了两个，但镰刀已经给了尸王。我会喊“锤完就走”。再往里贴，万一尸王救不下来，连你也要搭进去。',
        'Throw the stun to cover him. You caught two, but Scythe had already landed on Undying. Call “Stun and out.” If you close in and he still dies, they can take you too.',
        'Дай стан, чтобы прикрыть Зомби. Ты задел двоих, но коса уже легла. Я бы сказал «Стан и отходим». Если пойдёшь в упор и не спасёшь Зомби, рискуешь отдать и себя.',
        'Lanza el martillo para cubrirlo. Aturdiste a dos, pero la Guadaña ya había caído sobre Undying. Yo diría «Martillo y atrás». Si te acercas y no logras salvarlo, pueden matarte también.');
      return {verdict:call,story:[{title:call,detail:decision,evidence:[trade,hit]},{title,detail,evidence:[caught,turn]}],
        findings:[],highlights:[],blind_spots:[],game_plan:{main_reason:'team_play',why:decision,evidence:[trade,hit,chase]}};
    }
    return {verdict:title,story:[{title,detail,evidence:[caught,turn]}],findings:[],highlights:[],blind_spots:[],
      game_plan:{main_reason:'team_play',why:detail,evidence:[caught,turn,bkb]}};
  }
  const push = cite(['log:building:0','log:building:1','log:building:2'],
    '18:07 到 19:46，对面上、中、下三座一塔接连掉了。',
    'Between 18:07 and 19:46 all three enemy tier ones fell, top to bottom.',
    'С 18:07 по 19:46 упали все три вражеские Т1, от верхней до нижней.',
    'Entre 18:07 y 19:46 cayeron las tres primeras torres rivales, de arriba abajo.');
  const absent = cite(['distance:beastmaster:undying:34-35'],
    '开局 00:34，尸王离你 3827 码。','At 00:34 Undying was 3827 units away.',
    'В 00:34 до Зомби было 3827.','A los 00:34 Undying estaba a 3827 unidades.');
  const nearby = cite(['distance:beastmaster:undying:279-280','log:cast:136','log:cast:137'],
    '幻刺跳尸王，尸王立墓碑。4:39 兽王离尸王 507 码。',
    'PA jumped Undying and he dropped Tombstone. Beastmaster was 507 units away at 4:39.',
    'Фантомка прыгнула на Зомби, он поставил Томбу. В 4:39 Бистмастер был в 507 единицах от него.',
    'PA saltó a Undying y este puso la Lápida. A 4:39 Beastmaster estaba a 507 unidades.');
  const laneTrade = cite(['log:cast:138','log:death:9','log:death:10'],
    '兽王接飞斧，豪猪击杀剧毒。幻刺击杀尸王。',
    'Beastmaster followed with Wild Axes. His boar killed Veno, then PA killed Undying.',
    'Бистмастер дал топоры. Кабан добил Веномансера, затем Фантомка убила Зомби.',
    'Beastmaster lanzó sus hachas. El jabalí mató a Venomancer y luego PA mató a Undying.');
  const verdict = speak('推塔能赢，怕的是追人时幻刺切后排。','You can take towers. Chasing opens the back line to PA.',
    'Вышки падают, но в погоне вы открываете тыл Фантомке.','Podéis tirar torres. Al perseguir dejáis la retaguardia a PA.');
  const story = [
    {
      title:speak('塔拆了，还要接这波吗？','The tower’s down. Keep fighting?','Вышка упала. Продолжать драку?','Cayó la torre. ¿Seguimos?'),
      detail:speak('推上二塔没问题。可斯温在下，天怒刚交过大，吼住人也难秒。塔快掉时，兽王就能喊“拿塔就走，我留吼接尸王”。',
        'Taking top tier two was good. Sven is bottom and Sky’s ult is down. Who bursts a target during Roar? Beastmaster can call it before the tower falls. “Take it and leave. I’ll cover Undying.”',
        'Забирать верхнюю Т2 стоило. Но Свен внизу, у Ская нет ульта. Кто добьёт за рёв? Пока вышка падает, Бистмастер может сказать «Сносим и уходим, я прикрою Зомби».',
        'Bien por tirar la torre. Sven está abajo y Sky ya gastó la ulti. ¿Quién remata durante el rugido? Antes de tumbarla, Beastmaster puede decir «Torre y atrás, cubro a Undying».'),
      evidence:[tower,split],
    },
    {
      title:speak('想接尸王，这吼值吗？','Does Roar save Undying?','Рёв спасёт Зомби?','¿Salva el rugido a Undying?'),
      detail:speak('回头接尸王没错，可吼斧王和小仙女的恐惧叠了，死灵法照样能给尸王镰刀。吼都交了，就趁斧王动不了往回拉，别站着跟他对砍。',
        'Covering Undying makes sense. Roar overlaps Willow’s fear on Axe, leaving Necrophos free to Scythe Undying. You’ve spent Roar. Use those seconds to back off instead of hitting Axe.',
        'Прикрыть Зомби стоило. Но рёв в Акса совпал со страхом Феи, а Некрофос всё равно дал косу в Зомби. Раз уж дал рёв, отходи, пока Акс в стане.',
        'Cubrir a Undying tiene sentido. El rugido a Axe se solapa con el miedo de Willow y Necrophos puede usar la Guadaña. Ya gastaste el rugido. Retrocede mientras Axe está aturdido.'),
      evidence:[check,scythe],
    },
    {
      title:speak('吼住幻刺，斯温跟得上吗？','Can Sven get to PA in time?','Свен успеет к Фантомке?','¿Llega Sven a pegarle a PA?'),
      detail:speak('想秒幻刺，这波开早了。斯温刚开始传送就该喊“等我跳”。等天怒已经捆了，你再捏着吼，天怒可能死得更快。该等的是第一手。',
        'Too early for a kill. As his TP starts, Sven can call “Wait for my Blink.” Once Sky has used Atos, holding Roar could cost him his life even sooner. Delay the first move.',
        'Для убийства начали рано. Ещё на телепорте Свен мог сказать «Ждите мой блинк». Когда Скай уже дал Атос, без рёва он мог погибнуть ещё раньше. Подождать стоило до Атоса.',
        'Abristeis pronto. Al empezar el TP, Sven puede pedir «Esperad a mi salto». Una vez que Sky gasta Atos, guardar el rugido podría costarle la vida aún antes. Había que esperar antes de Atos.'),
      evidence:[catchUp,follow],
    },
    {
      title:speak('现在喊斯温回头，来得及吗？','Can Sven turn back now?','Свен успеет вернуться?','¿Puede volver Sven ahora?'),
      detail:speak('晚了。剧毒还没死，斯温已经被斧王吼住了。你一交大就该喊“没吼了，天怒靠我，防幻刺”。等斧王倒了，幻刺已经跳到天怒脸上。',
        'Too late for an immediate turn. Axe caught Sven before Veno died. The call comes as you spend Roar. “No Roar. Sky, stay with me. Watch PA.” She jumps Sky before Axe falls.',
        'Поздно. Акс поймал Свена ещё до смерти Веномансера. Сразу после ульта скажи «Рёва нет, Скай, ко мне, ждём Фантомку». Она прыгает на Ская до гибели Акса.',
        'Tarde. Axe provocó a Sven antes de que cayera Veno. Avisa al gastar la ulti. «Sin rugido. Sky, quédate conmigo. Ojo con PA». Salta a Sky antes de que muera Axe.'),
      evidence:[caught,turn],
    },
    {
      title:speak('落后了，这次怎么打回来？','How do you fight back here?','Как отыграться здесь?','¿Cómo remontar aquí?'),
      detail:speak('这次吼斧王值。天怒能接大，你们先杀斧王，再收死灵法和剧毒。幻刺换掉了斯温，但这波你们杀了三个。能先秒一个，就不用死等幻刺。',
        'Roaring Axe works here. Sky can follow with Mystic Flare. You kill Axe, Necrophos and Veno before PA takes Sven. A quick pick is worth more here than waiting for PA.',
        'Здесь рёв в Акса оправдан. Скай успевает дать ульт. Вы убиваете Акса, Некрофоса и Веномансера. Фантомка забирает Свена, но размен в вашу пользу.',
        'Aquí sí compensa rugir a Axe. Sky puede encadenar la ulti. Matáis a Axe, Necrophos y Veno antes de que PA mate a Sven. Valía la pena empezar sin esperar a PA.'),
      evidence:[axe,comeback],
    },
    {
      title:speak('还是斧王，这次还接吼吗？','Same Axe. Follow with Roar?','Снова Акс. Давать рёв?','Otra vez Axe. ¿Encadenas rugido?'),
      detail:speak('这次我会留。天怒还没活，斯温黑皇杖没好。就趁这锤喊“斯温往回走，我留吼等幻刺”。斧王跑了能接受，斯温倒了谁守高地？',
        'I’d hold it. Sky is dead and Sven’s BKB is down. As the hammer lands, call “Sven, back up. I’ll keep Roar for PA.” Let Axe go. If Sven falls, who defends high ground?',
        'Я бы приберёг. Скай ещё мёртв, БКБ Свена не готов. Под стан скажи «Свен, назад. Рёв оставлю на Фантомку». Пусть Акс уйдёт. Без Свена кто защитит базу?',
        'Yo esperaría. Sky sigue muerto y Sven no tiene BKB lista. Al caer el martillo, avisa «Sven, atrás. Guardo el rugido para PA». Que se vaya Axe. Sin Sven, ¿quién defiende la base?'),
      evidence:[hammer,dive],
    }
  ];
  const last = {
      title:speak('最后一波，来得及吼吗？','Was there time for Roar?','Было время на рёв?','¿Daba tiempo a rugir?'),
      detail:speak('大招没在冷却。幻刺跳过来，紧接着就出了重击。站位每秒才记一次，光凭这段数据，没法说兽王手慢。',
        'Roar was ready. PA jumped in and a bash followed. Positions are sampled once a second, too coarse to blame Beastmaster’s reactions.',
        'Рёв был готов. После прыжка Фантомки почти сразу прошёл баш. Координаты записаны раз в секунду. Этого мало, чтобы судить о реакции.',
        'El rugido estaba listo. Tras el salto de PA llegó el aturdimiento. Las posiciones se registran cada segundo. Eso no basta para juzgar los reflejos.'),
      evidence:[clash],
  };
  const counter = {
    title:speak('这吼要留给幻刺吗？','Save Roar for PA?','Беречь рёв для Фантомки?','¿Guardar el rugido para PA?'),
    claim:speak('死灵法的恐惧快结束了。接吼能让斯温砍死他，省了有放跑他的风险。可幻刺再跳天怒，你就少了一个能穿黑皇杖的控。',
      'Fear is wearing off. Roar gives Sven time to finish Necrophos. Saving it risks letting him go. The cost is losing your way to stop PA through BKB.',
      'Страх на Некрофосе заканчивается. Под рёв Свен успевает добить. Сбережёшь рёв — враг может уйти. Потратишь — нечем прервать Фантомку сквозь БКБ.',
      'Se acaba el miedo de Necrophos. El rugido permite que Sven lo remate. Si lo guardas, podría escapar. Si lo gastas, pierdes una forma de parar a PA incluso con BKB.'),
    evidence:[commit,spread,bkb,pierce],
    actions:[{when:speak('交吼时','As you Roar','Когда даёшь рёв','Al usar el rugido'),
      do:speak('喊“天怒靠我”，自己也往他那边走。','Ask Sky to come closer and move toward him too.','Позови Ская к себе и сам иди ему навстречу.','Pide a Sky que se acerque y ve hacia él.'),
      why:speak('你们越走越远，幻刺更容易单抓天怒。','The wider the gap, the easier it is for PA to isolate Sky.',
        'Чем вы дальше друг от друга, тем проще Фантомке поймать Ская одного.','Cuanto más os separéis, más fácil le será a PA aislar a Sky.')}],
  };
  const gear = {
    title:speak('幻刺不到半血，追吗？','PA is below half. Chase?','У Фантомки меньше половины. За ней?','PA está a menos de la mitad. ¿La sigues?'),
    claim:speak('我会退。斯温、尸王都死了，天怒没大。你没跳刀，也没黑皇杖，走过去反被斧王先吼。想抢先手，可以在烟斗后先补跳刀，代价是强袭晚出。',
      'Back off. Sven and Undying are dead. Sky has no ult. With no Blink or BKB, walking in gives Axe the first move. For initiation I’d consider Blink after Pipe, at the cost of a later Assault Cuirass.',
      'Я бы отошёл. Свен и Зомби мертвы, Скай без ульта. Нет блинка и БКБ. Пока идёшь пешком, первым прыгает Акс. Для инициации можно взять блинк после Пайпа, но Кирасу тогда соберёшь позже.',
      'Yo retrocedería. Sven y Undying están muertos y Sky no tiene ulti. Sin Daga ni BKB entras andando y Axe inicia primero. Para iniciar tú, puedes comprar Daga después de Pipa. Retrasarías la Coraza.'),
    evidence:[
      cite([state(2156),'distance:beastmaster:phantom_assassin:2156-2163','log:death:75'],
        '幻影刺客剩 39% 血，离兽王 1632 码。斯温和尸王阵亡，天怒大招在冷却。',
        'PA had 39% HP and was 1632 units away. Sven and Undying were dead. Mystic Flare was down.',
        'У Фантомки 39% здоровья, до неё 1632. Свен и Зомби мертвы, ульт Ская не готов.',
        'PA tenía 39% de vida y estaba a 1632 unidades. Sven y Undying habían muerto. La ulti de Sky estaba en recarga.'),
      cite(['build:beastmaster','item:beastmaster:pipe','item:beastmaster:assault'],
        '兽王出了神杖、烟斗和强袭。装备记录里没有跳刀和黑皇杖。',
        'Scepter, then Pipe, then Assault Cuirass. No Blink or Black King Bar in Beastmaster’s inventory history.',
        'У Бистмастера Аганим, Пайп и Кираса. В истории предметов Бистмастера нет блинка и БКБ.',
        'Primero Cetro, luego Pipa y Coraza. Ni Daga ni Vara del Rey Negro en el historial de Beastmaster.'),
      cite(['log:item_use:960','log:effect:287','log:effect:288'],
        '斧王跳吼兽王，幻刺接重击。','Axe blinked and caught Beastmaster in Call. PA followed with a bash.',
        'Акс с блинка поймал Бистмастера в агр, Фантомка дала баш.',
        'Axe saltó y provocó a Beastmaster. PA lo aturdió después.'),
      cite(['log:death:76','audit:beastmaster:primal_roar'],
        '36:05 兽王阵亡，大招就绪没放。','At 36:05 Beastmaster died with Roar ready and unused.',
        'В 36:05 Бистмастер погиб с готовым рёвом, не применив его.','A 36:05 Beastmaster murió con el rugido disponible sin usarlo.'),
    ],
    actions:[{
      when:speak('尸王倒下时','When Undying falls','Когда погибает Зомби','Al morir Undying'),
      do:speak('喊“别追，靠天怒打”。','Call “Stop chasing. Play around Sky.”','Скажи «Не гонимся, играем со Скаем».','Avisa «No la sigáis, juntos con Sky».'),
      why:speak('宁可让幻刺走，等她再跳进来接吼。','Let PA go. Keep Roar for her next jump.',
        'Пусть Фантомка уйдёт. Оставь рёв на её следующий прыжок.','Deja que escape PA. Guarda el rugido para cuando salte.'),
    }],
  };
  const lane = {
    title:speak('尸王挨跳，先打谁？','PA jumps Undying. Who do you hit?','Фантомка на Зомби. Кого бить?','PA salta a Undying. ¿A quién pegas?'),
    detail:speak('开局尸王离得远，别一个人硬拼。这波他就在旁边，墓碑一立，斧子和猪跟上打剧毒。尸王也死了，但换掉了一个。',
      'Don’t trade alone as the lane starts. Here you’re close enough to follow Tombstone with axes and the boar. Hitting Veno secured a trade when Undying died.',
      'В начале не дерись один. Здесь ты рядом, под Томбу успевают топоры и кабан. Убили Веномансера, потеряли Зомби. Размен один в один.',
      'Al principio evita pelear solo. Aquí estás cerca para acompañar la Lápida con hachas y jabalí. Al matar a Veno compensasteis la muerte de Undying.'),
    evidence:[nearby,laneTrade,absent],
  };
  // The recording pairs contrasting choices. These directions must
  // survive the same verifier as any generated review.
  const anchor=i=>story[i].evidence[0].refs[0];
  const watch=[
    {ref:anchor(0),ally:'sven',enemy:'axe',compare:anchor(2)},
    {ref:anchor(1),ally:'undying',enemy:'necrolyte',setup:anchor(0),compare:anchor(5)},
    {ref:anchor(3),ally:'skywrath_mage',enemy:'phantom_assassin',setup:counter.evidence[0].refs[0],compare:anchor(2)},
    {ref:anchor(4),ally:'skywrath_mage',enemy:'axe',compare:anchor(5)},
  ];
  const role=(hero,...text)=>({hero,job:speak(...text)});
  const draft_blueprint={
    our_strengths:speak('吼住一个，斯温能砍，天怒也能接大。','Sven or Sky can finish a target held by Roar.',
      'Свен или Скай могут добить цель под рёвом.','Sven o Sky pueden rematar al objetivo del rugido.'),
    our_weaknesses:speak('斧王拖住斯温，幻刺就有机会绕过去切天怒。','While Axe holds Sven, PA can go around him for Sky.',
      'Пока Акс держит Свена, Фантомка может зайти к Скаю.','Si Axe retiene a Sven, PA puede rodearlo y saltar sobre Sky.'),
    win_condition:speak('带兵点塔，等他们来守。谁能接吼，决定你能不能先手。','Bring the wave to the tower. Who can follow Roar when they come to defend?',
      'Подведите крипов к вышке. Когда придут защищать, кто сможет дать урон под рёв?','Lleva la oleada a la torre. Cuando la defiendan, ¿quién puede seguir tu rugido?'),
    my_team_roles:[
      role(hero,'有人能接伤害再吼，否则留给切后排的幻刺。','Roar with follow-up or save it for PA diving your back line.',
        'Реви под урон команды или оставь рёв на прыжок Фантомки.','Usa el rugido con apoyo o guárdalo por si PA salta atrás.'),
      role('sven','能赶到就报一声，别让兽王空等。','Tell Beastmaster when you can get there.','Скажи Бисту, когда будешь рядом.','Avisa a Beastmaster de cuándo llegas.'),
      role('skywrath_mage','跟吼接大，打完回到能被保护的位置。','Follow Roar with your ult, then fall back into cover.',
        'Дай ульт под рёв и отойди к своим.','Lanza la ulti tras el rugido y vuelve con tu equipo.'),
      role('dark_willow','把恐惧和吼错开，接下一手。','Stagger Terrorize and Roar.','Дай страх после рёва, не одновременно.','Encadena el miedo con el rugido sin solaparlos.'),
      role('undying','让对手先来找你，确认后面有人再往前。','Draw them in only with backup.','Выманивай соперника, когда свои рядом.','Atrae al rival cuando tengas apoyo.'),
    ],
    enemy_roles:[
      role('axe','先缠住能接吼的斯温。','Tie up Sven before he can follow Roar.','Связать Свена до рёва.','Retener a Sven antes de que siga el rugido.'),
      role('phantom_assassin','等吼交了再切天怒。','Go for Sky once Roar is spent.','Прыгнуть на Ская после рёва.','Ir a por Sky tras el rugido.'),
      role('necrolyte','等前排掉血，再用镰刀收尾。','Use Scythe to finish a wounded frontliner.','Добить раненого героя впереди косой.','Rematar con la guadaña a quien aguanta delante.'),
      role('venomancer','拖住走在前面的人，掩护后排。','Slow the front line to cover the supports.','Замедлить передних, прикрывая поддержку.','Frenar la primera línea para cubrir a los apoyos.'),
      role('mirana','等斧王先控，再接箭。','Follow Call with Arrow.','Дать стрелу под агр Акса.','Encadenar la flecha con la llamada de Axe.'),
    ],
    teamfight_steps:[
      speak('推塔前先问斯温能不能到，天怒有没有大。','Before pushing, check where Sven is and whether Sky has his ult.',
        'Перед пушем проверь, где Свен и есть ли ульт у Ская.','Antes de empujar, comprueba dónde está Sven y si Sky tiene la ulti.'),
      speak('没人能接就拿塔后退。交了吼就喊天怒靠过来。','With no follow-up, leave after the tower. Once you Roar, call Sky back to you.',
        'Без урона отойдите после вышки. После рёва позови Ская к себе.','Sin apoyo, sal tras tirar la torre. Cuando uses el rugido, pide a Sky que se acerque.'),
    ],
  };
  // The last fight is inconclusive. Keep it in the timeline, and use
  // the successful Axe pick and lane trade to explain actual good play.
  return { verdict, story:[...story.slice(0,4),story[5],last], watch, draft_blueprint,
    findings:[counter,gear], highlights:[story[4],lane], blind_spots:[],
    game_plan:{main_reason:'team_play',
      why:speak('你们连拆三座一塔。趁斯温能接吼，推下一座，谁来守就打谁。对面最舒服的是斧王拖住斯温，幻刺绕过他切天怒。斯温不在，塔拿了就散。',
        'You took all three tier ones in quick succession. Push while Sven can follow Roar and kill whoever defends. Axe wants to hold Sven while PA jumps Sky. Without Sven, take the tower and leave.',
        'Вы быстро снесли три Т1. Давите дальше, пока Свен готов бить под рёв. Акс хочет связать Свена, а Фантомка — прыгнуть на Ская. Без Свена берите вышку и уходите.',
        'Tirasteis las tres primeras torres seguidas. Seguid cuando Sven pueda rematar a quien defienda. Axe quiere retener a Sven para que PA salte a Sky. Sin Sven, torre y atrás.'),
      evidence:[push,tower,caught,turn],
      tempo_check:[
        {phase:'mid',should:speak('上二塔到手，趁能接应的人还没走远就撤。','Leave with the top tier two while allies are still close.',
          'Снесли верхнюю Т2 — уходите, пока союзники рядом.','Retiraos al caer la segunda torre de arriba, con los aliados aún cerca.'),
          actual:speak('塔拿到了。天怒越走越远，兽王还在跟斧王对砍。尸王和兽王先后阵亡。',
            'The tower fell. Sky moved away while Beastmaster kept hitting Axe. Undying and Beastmaster died.',
            'Вышку снесли. Скай уходил, а Бист ещё бил Акса. Погибли Зомби и Бист.',
            'Cayó la torre. Sky se alejaba y Beastmaster seguía pegando a Axe. Murieron Undying y Beastmaster.'),
          evidence:[tower,split,scythe]},
        {phase:'late',should:speak('保住斯温守高地，斧王跑了也能接受。','Keep Sven alive for high ground, even if Axe escapes.',
          'Сохраните Свена для защиты базы, даже если Акс уйдёт.','Proteged a Sven para defender la base, aunque escape Axe.'),
          actual:speak('天怒还没复活，斯温没有黑皇杖可用。吼交给斧王，幻刺跳进来，斯温倒了。',
            'Sky was still dead. Sven’s BKB was on cooldown. Roar went on Axe, PA jumped in and Sven died.',
            'Скай был мёртв, БКБ Свена на перезарядке. Рёв ушёл в Акса, влетела Фантомка, Свен погиб.',
            'Sky seguía muerto y la BKB de Sven estaba en recarga. El rugido fue para Axe, PA saltó y murió Sven.'),
          evidence:[hammer,dive]},
      ]} };
}
export async function studyComplete({system,messages,tools}) {
  const lang = system.includes('简体中文')?'zh':system.includes('на русском языке')?'ru':system.includes('en español')?'es':'en';
  const review = tools.some(t=>t.name==='submit_review');
  const input = messages[0]?.content??'';
  const hero = /"player_hero":"([a-z0-9_]+)"/.exec(input)?.[1]??'beastmaster';
  const match=Number(/"match_id":"?(\d+)/.exec(input)?.[1]);
  const unavailable = {text:{zh:'这段没有预录讲解。可以在地图上点人，查当时的状态。',en:'No recorded commentary here. Select a hero on the map to inspect this moment.',ru:'Для этого момента нет комментария. Выберите героя на карте, чтобы проверить его состояние.',es:'No hay comentario grabado aquí. Elige un héroe en el mapa para ver su estado.'}[lang]};
  const other=match===LANE_MATCH ? laneStudy(lang,hero) : null;
  const data=other?.review ?? studyReview(lang,hero);
  if (!tools.length && system.includes('translator')) return {text:'{}'};
  if (review) return { toolCalls:messages.at(-1)?.role!=='tool' ? (other?.calls() ?? calls(hero)) : [{name:'submit_review',args:data,id:'show'}] };
  const user=messages.filter(m=>m.role==='user').at(-1)?.content??'';
  const clock = Number(/"player_points_here":\{"time":([0-9.]+)/.exec(input)?.[1]);
  const [,lane] = data.highlights;
  const [counter,gear] = data.findings;
  // Each example uses the same primary evidence as the review. A new beat
  // must not shift a separate array of hard-coded timecodes.
  const byRef = new Map([...data.story,...data.highlights].map(b=>[b.evidence[0].refs[0],b]));
  const last=data.story.at(-1);
  const wonLane = /对线|下路|线上|laning|línea|лини/i.test(user);
  const plan = /运营|阵容|怎么赢|怎么输|怎么打这|game plan|win condition|план|cómo gan/i.test(user);
  const save = /省(下|大|吼|吗)|留(吼|大|给幻刺)|30:25|save roar|беречь рёв|guardar el rugido/i.test(user);
  const build = /出装|装备|跳刀|烟斗|35:5|36:|build|items|blink dagger|сборк|предмет|objetos/i.test(user);
  const immunity = /黑皇|魔免|bkb|бкб|black king bar|vara del rey negro/i.test(user);
  const stamp=/(?:^|[^\d])(\d{1,2}):([0-5]\d)(?:[.,](\d))?/.exec(user);
  const at=stamp ? Number(stamp[1])*60+Number(stamp[2])+Number(stamp[3]??0)/10 : clock;
  // This router is a table of contents for the offline recording only.
  // Keep every recorded answer tied to its own clip and its own lookups.
  const located = Number.isFinite(at);
  const near = (a,b)=>located && at>=a && at<=b;
  const finalFight=/最后|手慢|last fight|últim|последн/i.test(user);
  const chapter=(detail,evidence)=>({detail,evidence});
  const known=(fact)=>chapter(fact.fact,[fact]);
  const select=()=>{
    if(other) return [other.follow(user,at)];
    if(hero==='sven'&&(!located||near(1655,1670)))return [data.story[0],['exit']];
    if(hero!=='beastmaster') return !located || near(1820,1849) ? [data.story.at(-1),['caught']] : [];
    if(immunity && located && !near(1640,1660) && !near(1820,1849) && !near(2150,2169) && !near(2340,2365))return [];
    if(finalFight) return [last,['end']];
    if(near(1820,1849) && /想先救|想保|想救|wanted to save|было спасти|quería salvar/i.test(user)) {
      const protect={
        zh:'想救队友，回头的方向是对的。再往前看，吼死灵法帮斯温接上了输出，也用掉了拦幻刺的控制。交吼就喊天怒靠过来，自己往他那边走。可以放走残血，别让幻刺单独抓到天怒。',
        en:'Turning back made sense for a save. Roaring Necro let Sven hit, but spent your answer to PA. As soon as you Roar, call Sky over and move toward him. Let a low target go if staying would leave him isolated.',
        ru:'Развернуться ради спасения было правильно. Рёв по Некрофосу дал Свену время бить, но ты потратил контроль против Фантомки. Сразу после рёва позови Ская и иди ему навстречу. Лучше упустить цель, чем оставить Ская одного.',
        es:'Para salvar a un aliado, volver tenía sentido. El rugido a Necro dejó pegar a Sven, pero gastaste el control contra PA. Al rugir, llama a Sky y acércate a él. Mejor dejar escapar a un rival que dejar solo a Sky.',
      }[lang];
      return [chapter(protect,counter.evidence),['caught','save','jump','roar']];
    }
    if(plan) return [chapter(data.game_plan.why,data.game_plan.evidence),['push','tower','caught']];
    if(wonLane) return [lane,['lane']];
    if(build || near(2150,2169)) return [chapter(gear.claim,gear.evidence),['gear','roar']];
    if(save) return [chapter(counter.claim,counter.evidence),['caught','save','jump','roar']];
    if(immunity && (!located || near(1640,1660))) {
      const fact=counter.evidence.find(e=>e.refs.includes('log:item_use:712'));
      return [known(fact),['jump','roar']];
    }
    if(immunity && near(1820,1849)) {
      const fact=counter.evidence.find(e=>e.refs.includes('log:item_use:818'));
      return [known(fact),['caught']];
    }
    if(near(2500,2520)) return [last,['end']];
    if(near(2340,2365)||/守高地/.test(user)) return [byRef.get('state:'+hero+':2350'),['late']];
    if(near(2000,2035)||/打回来/.test(user)) return [byRef.get('log:cast:1349'),['pick']];
    if(near(1824,1826.9)) return [chapter(counter.claim,counter.evidence),['caught','save','jump','roar']];
    if(near(1820,1849)||/回头|保天怒|剧毒|先杀|追斧王|necro|некр|turn back|volver.*sven|свен.*верну/i.test(user))
      return [byRef.get('state:'+hero+':1829'),['caught']];
    if(near(1640,1660)||/等斯温/.test(user)||(!located&&/幻刺|斯温|phantom|фантом/i.test(user)))
      return [byRef.get('log:item_use:708'),['jump']];
    if(near(1518,1533)||/接尸王|救尸王|cover undying/i.test(user)) return [byRef.get('log:cast:1001'),['cover']];
    if(near(26,42)||near(268,288))return [lane,['lane']];
    if(near(1484,1517.9)||/塔拿|塔拆|tower|torre|вышк/i.test(user)) return [byRef.get('state:'+hero+':1506'),['tower']];
    return [];
  };
  const [beat,sections]=select();
  if(!beat)return unavailable;
  const firstRef=beat.evidence[0].refs[0];
  if(messages.at(-1)?.role!=='tool') {
    return {toolCalls:other ? other.calls(beat) : calls(hero,sections)};
  }
  const refClock = record=>{
    if (!record || typeof record!=='object') return null;
    if(record.ref===firstRef) return record.clock;
    for(const r of Object.values(record)) {
      const result=refClock(r);
      if(result) return result;
    }
  };
  const records=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
  const time=refClock(records);
  if (!time) return unavailable;
  return {text:beat.detail.includes(time)&&immunity ? beat.detail : time+' · '+beat.detail};
}
