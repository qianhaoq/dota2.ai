import type { Lang } from './playback';
import type { Answer } from './attackAnswers';

const words={
  action:['Item in play','实战用装','Предмет в игре','Objeto en acción'],
  another:['Other patch','其他版本','Другой патч','Otro parche'],
  watch:['Watch a separate match','另看一局','Смотреть другой матч','Ver otra partida'],
  uses:['{n} uses','{n} 次','Применений · {n}','{n} usos'],
  options:['Counter items','克制装备','Предметы против','Objetos contra'],
  compare:['Compare your build','对照本局出装','Сравнить со сборкой','Comparar tu equipo'],
  same:['Same price as {x}','与{x}同价','Цена как у {x}','Mismo precio que {x}'],
  fullCost:['Full price','总价','Цена','Precio'],
  item:['Item','装备','Предмет','Objeto'],
  prior:['Deaths','此前阵亡','Смерти','Muertes'],
  arrival:['Received','到手','Время','Entrega'],
  detail:['Only kills by {x} before each item arrived. List prices do not tell us how much gold you had.',
    '只统计每件装备到手前被{x}击杀的次数。成装总价不能说明当时有钱换购。',
    'Учтены только смерти от {x} до получения каждого предмета. По полной цене нельзя судить, сколько было золота.',
    'Solo cuentan las muertes a manos de {x} antes de recibir cada objeto. El precio total no indica cuánto oro tenías.'],
  choose:['Choose opponent','切换对手','Выбрать соперника','Elegir rival'],
  deaths:['Deaths to this hero','击杀你','Смертей от героя','Muertes ante el héroe'],
  times:['','次','',''],
  last:['Last cast → death','最近一次施放 → 阵亡','Последнее применение → гибель','Último uso → muerte'],
  before:['{n} before {x}','{x}到手前 {n} 次','До {x} — {n}','{n} antes de {x}'],
  gold:['gold','金','зол.','oro'],
  base:['base','基础','база','base'],
  held:['First held','到手','В инвентаре с','En inventario'],
  used:['Used','使用','Применение','Uso'],
  cooling:['On cooldown at death','阵亡时冷却中','На перезарядке в момент гибели','En recarga al morir'],
  death:['Death','阵亡','Гибель','Muerte'],
  ghost:['Ghost','绿杖','Гост','Etéreo'],
  cyclone:['Eul’s','吹风','Еул','Eul'],
  heavens_halberd:['Halberd','天堂之戟','Алебарда','Alabarda'],
  self:['Self-save','自保','Защита','Salvarte'],
  strip:['Dispel','驱散','Развеять','Disipar'],
  wait:['Stall','拖时间','Выиграть время','Ganar tiempo'],
  disarm:['Disarm','缴械','Бессилие','Desarmar'],
  physical:['When they jump you, use it on yourself to block physical damage. You can’t attack and take more magic damage.',
    '对手贴脸时，开绿杖躲物理伤害。期间你不能普攻，还会受到更多魔法伤害。',
    'Если прыгают на тебя, включи Гост против физического урона. Ты не сможешь атаковать и получишь больше магического урона.',
    'Si van a por ti, actívalo para evitar el daño físico. No podrás atacar y recibirás más daño mágico.'],
  layer:['It won’t clear {x} stacks.','已有的「{x}」层数还在。','Заряды {x} не сбросятся.','No elimina las acumulaciones de {x}.'],
  purge:['Lift the enemy to purge {x} while it’s active.','趁「{x}」还在，吹起对手就能驱散它。',
    'Подними врага, пока действует {x}, чтобы снять эффект.','Eleva al rival mientras dura {x} para disipar el efecto.'],
  lift:['Lift the enemy to interrupt their attacks.','吹起对方，打断连续普攻。','Подними врага, чтобы прервать серию атак.','Eleva al rival para interrumpir sus ataques.'],
  cycloneLimit:['Debuff immunity blocks the lift. You can lift yourself to buy time, but that won’t strip enemy buffs.',
    '他有减益免疫时吹不起来。自吹能拖时间，驱不掉他的增益。',
    'Невосприимчивость к эффектам блокирует подъём. Подняв себя, ты выиграешь время, но не снимешь усиления врага.',
    'La inmunidad a efectos negativos impide elevar al rival. Elevarte te da tiempo, pero no elimina sus mejoras.'],
  disable:['If they jump a teammate, disarm the attacker. They can still cast spells. Check for debuff immunity first.',
    '他切队友时，趁他没有减益免疫，用天堂之戟让他打不出普攻。他仍能放技能。',
    'Если враг прыгнул на союзника, наложи на врага бессилие. Он сможет колдовать. Дождись конца невосприимчивости к эффектам.',
    'Si salta sobre un aliado, desarma al atacante. Aún podrá lanzar hechizos. Espera a que termine su inmunidad a efectos negativos.'],
  cleanses:['{x} can remove the disarm.','「{x}」能解缴械。','{x} снимает бессилие.','{x} puede disipar el desarme.'],
  readings:['Health and distance','双方血量与间距','Здоровье и расстояние','Salud y distancia'],
  apart:['Gap','间距','Между','Dist.'],
  lastFive:['Last 5s before death','阵亡前 5 秒','За 5 с до гибели','5 s antes de morir'],
  actions:['Your casts, the killer’s and enemy spells or items targeting you. Times can tie.',
    '看双方出手，也列出其他敌人对你用的技能和物品。同一时刻不分先后。',
    'Ваши действия, действия убийцы и направленные на вас умения и предметы врагов. Порядок в один момент неизвестен.',
    'Tus acciones, las de quien te mató y hechizos u objetos enemigos dirigidos a ti. Sin orden entre tiempos iguales.'],
  previous:['Previous action','上个动作','Назад','Acción anterior'],
  following:['Next action','下个动作','Вперёд','Acción siguiente'],
  window:['Cast in the 15s before death','阵亡前 15 秒内施放','Применение за 15 с до гибели','Uso en los 15 s antes de morir'],
} as const;
export const answerText=(lang:Lang)=>(k:keyof typeof words,x='',n=0)=>
  words[k][{en:0,zh:1,ru:2,es:3}[lang]].replace('{x}',()=>x).replace('{n}',String(n));

export function explainItem(a:Answer, lang:Lang) {
  const t=answerText(lang);
  const sentences=a.id==='cyclone' ? [a.dispel?t('purge',a.dispel):t('lift'),t('cycloneLimit')] :
    a.id==='ghost' ? [t('physical'),a.stacks&&t('layer',a.stacks)] :
    [t('disable'),a.strong&&t('cleanses',a.strong)];
  return sentences.filter(Boolean).join(lang==='zh'?'':' ');
}
