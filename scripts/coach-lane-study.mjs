/** Offline second replay. This commentary is never part of the agent prompt or blind data. */
export const LANE_MATCH = 9080127650;

export function laneStudy(lang, hero) {
  const tr = (...variants) => variants[['zh','en','ru','es'].indexOf(lang)];
  const cite = (refs,...lines) => ({refs,fact:tr(...lines)});
  const state = t=>'state:'+hero+':'+t;
  const at = t=>['game_state',{hero,at:t}];
  const log = (from,to,...kinds)=>['replay_query',{mode:'log',from,to,kinds}];
  const reads = new Map();
  const pause = (title,detail,evidence,tools)=>{
    const beat={title,detail,evidence};
    reads.set(beat,tools);
    return beat;
  };

  const curse = pause(
    tr('小鱼还在掉血，能换吗？','Slark is still taking damage. Trade?','Сларк теряет здоровье. Добивать?','Slark sigue perdiendo vida. ¿Lo rematas?'),
    tr('想换小鱼有道理，诅咒还在跳。可巫医已经死了，你还有九成多血，屠夫也能一路打你。我会在这儿收手，把血量留给第一个晚上。',
      'Maledict is still ticking. Tempting, but Witch Doctor is dead and you have most of your HP. Pudge gets free hits if you chase. I’d keep the health for the first night.',
      'Проклятие ещё тикает. Добить Сларка заманчиво, но Доктор погиб, у тебя почти полное здоровье. Пока гонишься, Пудж бьёт тебя. Я бы поберёг здоровье до первой ночи.',
      'La maldición sigue haciendo daño. Tienta rematar, pero Witch Doctor ha muerto y tú conservas casi toda la vida. Si persigues, Pudge puede pegarte gratis. Guarda vida para la primera noche.'),
    [
      cite([state(270),'log:death:2','log:damage:717'],
        '巫医阵亡。4:30 夜魔剩 94% 血，小鱼剩 48%，还在吃诅咒。',
        'Witch Doctor is dead. At 4:30 Night Stalker has 94% HP and Slark has 48%. Maledict keeps ticking.',
        'Доктор погиб. В 4:30 у Баланара 94% здоровья, у Сларка 48%. Проклятие продолжает наносить урон.',
        'Witch Doctor murió. En 4:30 Night Stalker tiene 94% de vida y Slark 48%. La maldición sigue haciendo daño.'),
      cite(['log:damage:752','log:damage:759','log:death:3'],
        '夜魔还在打小鱼。屠夫平砍夜魔，随后击杀夜魔。',
        'Night Stalker kept hitting Slark. Pudge hit Night Stalker and killed him.',
        'Баланар продолжал бить Сларка. Пудж бил Баланара и убил его.',
        'Night Stalker siguió pegando a Slark. Pudge golpeó a Night Stalker y lo mató.'),
    ],[at(270),log(265,281,'death'),log(270,279,'damage')]);
  const partner = pause(
    tr('是巫医把你丢在线上了吗？','Did Witch Doctor leave you alone?','Доктор бросил тебя на линии?','¿Witch Doctor te dejó solo?'),
    tr('前两次都是巫医先倒，你才死。他后来确实去了上路。但你第三次死时，他已经回来了。先看每次少了个人之后，你还要不要打。',
      'In both early deaths Witch Doctor fell first. He did go top later. By your third death he was back. Rewind to the moment each fight became a one-on-two.',
      'Оба раза Доктор погибал первым. Позже он действительно ушёл наверх. К твоей третьей смерти он уже вернулся. Посмотри, в какой момент ты остался один против двоих.',
      'Las dos primeras veces, Witch Doctor cayó antes que tú. Luego sí fue arriba, pero ya había vuelto cuando moriste por tercera vez. Fíjate en cuándo te quedas solo contra dos.'),
    [
      cite(['log:death:0','log:death:1','lane:'+hero],
        '3:12 巫医倒，3:18 夜魔倒。夜魔对线期三次阵亡。',
        'Witch Doctor fell at 3:12 and Night Stalker at 3:18. Three lane deaths for Night Stalker.',
        'В 3:12 погиб Доктор, в 3:18 Баланар. У Баланара три смерти на линии.',
        'Witch Doctor cayó en 3:12 y Night Stalker en 3:18. Night Stalker murió tres veces en la fase de líneas.'),
      cite(['log:death:2','log:death:3'],
        '4:29 巫医倒，4:39 夜魔倒。','Witch Doctor fell at 4:29 and Night Stalker at 4:39.',
        'В 4:29 погиб Доктор, в 4:39 Баланар.','Witch Doctor cayó en 4:29 y Night Stalker en 4:39.'),
      cite([state(443),state(495),'log:death:9'],
        '7:23 巫医在上路，8:15 人在下路。屠夫击杀夜魔。',
        'Witch Doctor was top at 7:23 and bottom at 8:15. Pudge killed Night Stalker.',
        'В 7:23 Доктор наверху, в 8:15 внизу. Пудж убил Баланара.',
        'Witch Doctor estaba arriba en 7:23 y abajo en 8:15. Pudge mató a Night Stalker.'),
    ],[log(192,199,'death'),['lane_report',{hero:'night_stalker'}],at(443),at(495),log(495,496,'death'),log(267,281,'death')]);
  const levels = pause(
    tr('巫医回来了，为什么还打不过？','Witch Doctor is back. Fight now?','Доктор вернулся. Драться?','Volvió Witch Doctor. ¿Peleamos?'),
    tr('先退。小鱼和屠夫都六级。你五级，巫医三级，你还不到三成血。屠夫能咬人，巫医还插不了大。现在凑齐两个人也打不出同样的伤害。',
      'Back up. Slark and Pudge are both level six. You’re five with less than a third HP, Witch Doctor is three. Pudge can Dismember. Your support has no Death Ward yet.',
      'Отходи. Сларк и Пудж уже шестого уровня. У тебя пятый и меньше трети здоровья, у Доктора третий. Пудж может съесть тебя, а у Доктора ещё нет ульта.',
      'Retrocede. Slark y Pudge ya son nivel seis. Tú eres cinco con menos de un tercio de vida y Witch Doctor es tres. Pudge tiene Descuartizar. A tu apoyo aún le falta la ulti.'),
    [
      cite([state(490),'log:cast:188'],
        '夜魔 5 级，剩 29% 血。巫医 3 级。小鱼和屠夫都是 6 级。',
        'Night Stalker was level 5 at 29% HP. Witch Doctor was 3. Slark and Pudge were both 6.',
        'Баланар пятого уровня, здоровья 29%. У Доктора третий уровень, у Сларка и Пуджа шестой.',
        'Night Stalker era nivel 5 con 29% de vida. Witch Doctor era 3. Slark y Pudge eran nivel 6.'),
      cite(['log:cast:192','log:death:9','log:death:10'],
        '屠夫咬住夜魔，先杀夜魔，再杀巫医。',
        'Pudge used Dismember on Night Stalker, killed him, then killed Witch Doctor.',
        'Пудж съел Баланара и убил его, затем убил Доктора.',
        'Pudge usó Descuartizar contra Night Stalker. Lo mató y luego mató a Witch Doctor.'),
    ],[at(490),log(490,503,'cast','death')]);
  const winSide = ['slark','pudge','necrolyte','skeleton_king','dark_willow'].includes(hero);
  const angle = winSide
    ? tr('莱恩能杀，要追进去吗？','Lion is low. Go in?','Лион умирает. Стоит заходить?','Lion está a punto de caer. ¿Entras?')
    : tr('这次差三级，为什么能反杀？','Three levels behind. Why fight now?','Отстаёшь на три уровня. Почему можно драться?','Tres niveles por debajo. ¿Por qué ahora sí?');
  const choice = winSide
    ? tr('我会放掉莱恩，先走出巫医大招的火力范围。小鱼冲进去能杀莱恩，可夜魔一贴脸沉默，大招转好了也按不出来。这波你们赔了屠夫和小鱼。',
      'I’d let Lion go and move away from Death Ward. Slark gets Lion, but once Night Stalker silences him, a ready Shadow Dance is no escape. Your side loses Pudge and Slark.',
      'Я бы отпустил Лиона и вышел из-под ульта Доктора. Сларк добивает Лиона, но под сайленсом Баланара не нажать даже готовый ульт. Вы теряете Пуджа и Сларка.',
      'Yo dejaría escapar a Lion y saldría del alcance de la ulti de Witch Doctor. Slark mata a Lion, pero silenciado no puede usar su ulti aunque esté lista. Perdéis a Pudge y Slark.')
    : tr('小鱼 11 级，夜魔才 8 级。这次巫医已经插大，夜魔贴上去沉默，小鱼有大也按不出来。先收屠夫，再收小鱼。打落后局，等对方冲进你们的火力里。',
      'Slark is level 11 to Night Stalker’s 8. This time Death Ward is firing. Night Stalker closes in and silences Slark, denying Shadow Dance. Pudge falls, then Slark. Let them come into your damage.',
      'У Сларка 11-й уровень, у Баланара 8-й. Ульт Доктора уже стреляет. Баланар подходит и мешает Сларку нажать ульт сайленсом. Падают Пудж и Сларк.',
      'Slark es nivel 11 y Night Stalker 8. Esta vez la ulti de Witch Doctor ya dispara. Night Stalker se acerca y silencia a Slark, que no puede activar la suya. Caen Pudge y luego Slark.');
  const clash = pause(angle,choice,[
    cite([state(940),'log:cast:396','log:effect:111'],
      '15:40 巫医开大，小鱼大招就绪。15:41 夜魔沉默小鱼。',
      'At 15:40 Witch Doctor cast Death Ward and Shadow Dance was ready. At 15:41 Night Stalker silenced Slark.',
      'В 15:40 Доктор поставил вард, ульт Сларка готов. В 15:41 Баланар наложил на Сларка безмолвие.',
      'Witch Doctor lanzó su ulti en 15:40 y Slark tenía la suya lista. En 15:41 Night Stalker silenció a Slark.'),
    cite(['log:death:26','log:death:27','log:death:28'],
      '小鱼击杀莱恩。夜魔击杀屠夫和小鱼。',
      'Slark killed Lion. Night Stalker killed Pudge and Slark.',
      'Сларк убил Лиона. Баланар убил Пуджа и Сларка.',
      'Slark mató a Lion. Night Stalker mató a Pudge y a Slark.'),
  ],[at(940),at(942),log(936,947,'cast','effect','death'),log(942,946,'damage')]);
  const ward = pause(
    tr('这趟去中，眼插在哪？','Where did the wards go?','Куда поставлены варды?','¿Dónde quedaron los guardianes?'),
    tr('能确认你去了中路，点过眼。记录里没有落点，数不出插了几只，也不知道照到了谁。',
      'You went mid and used the ward dispenser. The recording lacks placements. I can’t tell how many wards went down or which heroes they revealed.',
      'Ты был в центре и использовал предмет с вардами. Нет координат установки. Сколько вардов поставлено и кого они раскрыли, неизвестно.',
      'Fuiste al medio y usaste el dispensador. Faltan las posiciones de los guardianes. No se sabe cuántos colocaste ni a quién revelaron.'),
    [
      cite([state(424),'log:item_use:119','log:item_use:120'],
        '7:04 巫医在中路河道，日志记下了用眼操作。',
        'At 7:04 Witch Doctor was in the river mid. The log records use of the ward dispenser.',
        'В 7:04 Доктор был на реке в центре и использовал предмет с вардами.',
        'En 7:04 Witch Doctor estaba en el río del medio. El registro muestra el uso del dispensador.'),
      cite(['wards:witch_doctor'],'这局缺少插眼记录。','Ward placements are missing.',
        'Нет записей об установке вардов.','Faltan los registros de colocación.'),
    ],[at(424),log(410,425,'item_use'),['ward_report',{hero:'witch_doctor'}]]);
  const primary = hero==='night_stalker';
  const support = hero==='witch_doctor';
  // Being left alone isn't itself a good play. Keep the lane history as
  // context, credit the silence during Death Ward and compare the earlier
  // two-on-two when the same combination was unavailable.
  const story = primary ? [curse,partner] : support ? [ward] : [clash];
  const positive=primary || support ? [clash] : [];
  const finding={
    title:levels.title, claim:levels.detail, evidence:levels.evidence,
    actions:[{
      when:tr('巫医回线但还没大时','When Witch Doctor returns without his ult',
        'Когда Доктор вернулся без ульта','Cuando vuelve Witch Doctor sin su ulti'),
      do:tr('先放这波兵，退到屠夫够不着的地方。','Give up this wave and back out of Pudge’s reach.',
        'Отдай волну и отойди от Пуджа.','Cede la oleada y sal del alcance de Pudge.'),
      why:tr('亏几个兵，也比两个人都死好。','A few missed creeps cost less than losing both heroes.',
        'Лучше пропустить несколько крипов, чем погибнуть вдвоём.','Perder unos creeps cuesta menos que morir los dos.'),
    }],
  };
  const lens=(at,enemy,other)=>({ref:state(at),ally:'witch_doctor',enemy,compare:state(other)});
  const review = {
    verdict: primary ? tr('下路先亏在追小鱼，反打也靠小鱼追进来。','You lost ground chasing Slark. You got a chance when he chased in.',
      'На линии ты гнался за Сларком. Шанс появился, когда погнался он.','Perdiste terreno persiguiendo a Slark. La oportunidad llegó cuando él se lanzó.') : angle,
    story, findings:primary?[finding]:[], highlights:positive, blind_spots:[],
    ...(primary && {watch:[lens(270,'slark',940),lens(490,'pudge',940),lens(940,'slark',490)]}),
    game_plan:{main_reason:'team_play',why:primary ?
      tr('别和小鱼、屠夫硬换血。让他们先冲进巫医大招的火力里，你再贴上去沉默小鱼，让他开不出大。',
        'Avoid trading hits with Slark and Pudge. Let them dive into Death Ward, then close in and silence Slark before he can use Shadow Dance.',
        'Не разменивайся со Сларком и Пуджом. Когда они зайдут под ульт Доктора, подойди и не дай Сларку включить ульт сайленсом.',
        'Evita intercambiar golpes con Slark y Pudge. Deja que entren en la zona de la ulti de Witch Doctor y silencia a Slark antes de que use la suya.')
      : choice,evidence:primary ? [...clash.evidence,levels.evidence[0]] : clash.evidence},
  };
  const follow = (q,t)=>{
    if(Number.isFinite(t)){
      if(support && t>=410 && t<=425)return ward;
      if(t>=920 && t<=960)return clash;
      if(!primary)return null;
      if(t>=475 && t<=505)return levels;
      if(t>=173 && t<=220 || t>=430 && t<=450)return partner;
      if(t>=256 && t<=286)return curse;
      if(!/眼|ward|辅助|反打|游走|支援|诅咒|support|камбэк|саппорт|soporte/i.test(q))return null;
    }
    if (support && /眼|ward|вард|guardi/i.test(q)) return ward;
    if(!primary || /15:|反杀|反打|翻盘|来得及开大|come.?back|remont|отыгр/i.test(q))return clash;
    if(/8:|等级|六级|level|nivel|уров/i.test(q)) return levels;
    if(/3:|丢下|辅助|游走|巫医去哪|support|soporte|поддерж|саппорт/i.test(q)) return partner;
    if(/4:|小鱼|诅咒|maledict|maldici|проклят/i.test(q)) return curse;
    return curse;
  };
  const calls = beat=>(beat?reads.get(beat):[...story,...positive,...(primary?[levels]:[])].flatMap(b=>reads.get(b)))
    .map(([name,args],i)=>({name,args,id:'lane'+i}));
  return {review,follow,calls};
}
