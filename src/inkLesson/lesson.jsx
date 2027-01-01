// An editorial Chinese lesson with its own data, URL history and local notes.
// Never use its events or judgments as fallback content for a live match.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { InkGallery } from '../studio/InkPortrait';
import { BM, SV, SK, DW, UD, PA, AX, NE, VE, MI, names, cast, D, order, cueOrder, cues } from './chapters';
import { ico, stamp } from './icons';
import events from './actions.json';
import frames from './frames.json';
import ledger from './scores.json';
import reviews from './roster.json';
import './paper.css';
import './replay.css';
import './mobile.css';
import { comparisons, decisions } from './decisions';
import './decisions.css';
import './lineups.css';

const gallery = document.createElement('span');
gallery.className = 'atlas-mount';
createRoot(gallery).render(
  <InkGallery
    lang="zh"
    heroes={cast}
    onOpen={() => {
      pause();
      stopTour();
    }}
    onHero={(k) => run('hero:' + k)}
  />,
);
const $ = (s, p = document) => p.querySelector(s),
  all = (s, p = document) => [...p.querySelectorAll(s)],
  main = $('main'),
  dlg = $('dialog');
const time = (t) =>
  String(Math.floor(t / 60)).padStart(2, '0') +
  ':' +
  String(Math.floor(t % 60)).padStart(2, '0') +
  (t % 1 ? '.' + Math.round(10 * (t % 1)) : '');
const num = (n) => Math.round(n).toLocaleString('en-US'),
  sign = (n) => (n == null ? '—' : (n === 0 ? '' : n > 0 ? '+' : '−') + num(Math.abs(n))),
  tone = (x) => (x > 0 ? 'teal' : x < 0 ? 'red' : '');
const face = (k, c = '') => `<img src="/ink/${k}.webp" class="face ${c}" alt="">`;
const b = (a, t, c = '', label = '', extra = '') =>
  `<button type="button" class="${c}" data-a="${a}" ${label ? 'aria-label="' + label + '"' : ''} ${extra}>${t}</button>`;
const icoGo = ico('right', 16),
  go = (a, t, c = 'link') => b(a, t + icoGo, c);
const peek = (id, t = '回看这波', style = 'link') => b('play:' + id, ico('play', 15) + t, style);
const state = { compare: 0, id: 30, minute: 31, free: false, zoom: false, focus: BM },
  notes = {},
  customs = {};
const reduced = matchMedia('(prefers-reduced-motion:reduce)'),
  narrow = matchMedia('(max-width:820px)');
let noFX = reduced.matches;
function animate(el, dist = 6) {
  if (!el || noFX) return;
  el.animate(
    [
      { opacity: 0.16, transform: 'translateY(' + dist + 'px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 320, easing: 'cubic-bezier(.19,.72,.3,1)' },
  );
}
// These panels compare the same question across two moments of this game.
// Keep the minute sample, the pause and the fractional event clocks distinct.
function duel(id) {
  const c = decisions[id];
  const palette = id === 33 || id === 18 ? 'caseGood' : id === 27 ? 'caseAmber' : 'caseBad';
  const chain = c.strip.map(([k, at, title], i) =>
    b('play:' + id + ':' + Math.ceil(at), face(k) + '<strong>' + title + '</strong><time>' + time(at) + '</time>',
      i === 1 ? 'centerAct' : '', '回看 ' + time(at) + ' ' + title)).join('');
  const comparison = id === 33 || id === 39;
  const span = comparison ? dist(frames[c.at][SK],frames[c.at][AX]) : null;
  const signal = comparison
    ? `<span class="reach" style="--extent:${(span / 6500 * 100).toFixed(2)}%"><i></i></span>`
    : '<span class="chapter-dash"></span>';
  return `<article class="case ${palette}">
    <div class="line"><div class="eyeline"><b>${c.tag}</b><span>${time(c.at)}　${c.place}</span></div>
    ${b('play:' + id + ':' + c.at, ico('play', 15) + '回看', 'tinyPlay', '回看 ' + time(c.at) + ' ' + c.place)}</div>
    <h2>${c.title}</h2>
    <div class="chain">${chain}</div>
    <div class="ink-signal"><span>${c.tell}</span>${signal}<b>${c.signal}</b></div>
    <p>${c.read}</p>
    ${b('pauseAt:' + id, ico('compare', 16) + '停在 ' + time(c.at) + '，看当时怎么选' + icoGo, 'weigh')}
    </article>`;
}
function comparisonPanel() {
  return `<section class="turn-pair" aria-labelledby="pair-title">
    <div class="line pair-nav"><h2 id="pair-title">两波对着看</h2>
    <div role="group" aria-label="按场面比较">${comparisons.map((p,i) =>
      b('pair:' + i, p.label, 'pair-option', '', 'aria-pressed="' + (state.compare === i) + '"')).join('')}</div></div>
    <div class="duel" aria-live="polite">${comparisons[state.compare].ids.map(duel).join('')}</div>
  </section>`;
}
function lifeGauge(hero, at) {
  const unit = frames[at]?.[hero];
  if (!unit?.alive || unit.pct == null) return '';
  const hp = unit.pct;
  return `<span class="lifeGauge" role="img" aria-label="${names[hero]}血量 ${hp}%"><i style="width:${hp}%;background:var(--${cast.indexOf(hero)<5?'teal':'red'})"></i></span>`;
}
function pauseCard(id) {
  const c = decisions[id];
  const facts = c.facts.map(([k, label, value]) =>
    `<div>${face(k)}${lifeGauge(k,c.at)}<span>${label}</span><b>${value}</b></div>`).join('');
  dialog(time(c.at) + '　' + c.place, `<section class="think">
    <h3>${c.question}</h3><div class="think-facts">${facts}</div>
    <p>${c.situation}</p>
    <small>全图回看 · 仅看此刻，玩家当时的视野可能不同</small>
    <div class="think-choices" role="group" aria-label="你的选择">${c.options.map(([choice],i) =>
        b('weigh:' + id + ':' + i, choice, 'weigh-option', '', 'aria-pressed="false"')).join('')}</div>
    <div class="think-answer" aria-live="polite" aria-atomic="true"></div>
    <div class="line think-go">${b('weigh:' + id + ':coach', '直接看教练思路', 'link')}
      ${b('resumeAt:' + id, ico('play',16) + '回到现场', 'quiet')}</div>
    </section>`);
}
function explainChoice(id, option) {
  const c = decisions[id];
  const reply = $('.think-answer', dlg);
  const advice = option === 'coach' ? '' : c.options[Number(option)][1];
  all('.weigh-option',dlg).forEach((el,i) => el.setAttribute('aria-pressed',String(i)===option));
  reply.innerHTML = `<div class="vermilion"><h4>我的判断</h4>${advice ? '<p>' + advice + '</p>' : ''}
    <strong>${c.rule}</strong></div><div><h4>后来发生了什么</h4><p>${c.result}</p></div>`;
  animate(reply, 5);
  // Keep the options above the explanation; don't scroll the document behind it.
  if (reply.getBoundingClientRect().bottom > dlg.getBoundingClientRect().bottom)
    dlg.scrollTo({top:Math.max(0,$('.think-choices',dlg).offsetTop - 14),behavior:noFX ? 'instant' : 'smooth'});
}

function lineups(id, live = false) {
  const card = (k) => {
    // Allow the two halves of a role to wrap without splitting hero or skill names.
    const role = live ? cues[id][cueOrder.indexOf(k)] : reviews[k].role
      .replace(/^(先手开团|接控|跟着控制|用恐惧|顶在|等交控|跳吼|顶前排，|消耗|侧面)/u, '$1<wbr>');
    return b(
      'hero:' + k,
      `<span class="pick-art">${face(k)}${k === BM ? '<i>你</i>' : ''}</span>
       <strong>${names[k]}${ico('right', 14)}</strong><small${live ? '' : ' class="pick-role"'}>${role}</small>`,
      'pick',
      '看' + names[k] + '的本局表现',
    );
  };
  return `<section class="lineups" id="squad" aria-labelledby="squad-title">
    <div class="line"><h2 id="squad-title">${live ? '这一波的十个人' : '十人复盘'}</h2>
      <span class="quiet">${live ? '点头像看这波动作和个人点评' : '选一位英雄，看关键动作和点评'}</span>
      ${live ? '' : '<a class="quiet" href="/r/9100904020?lang=zh&amp;hero=beastmaster">整局录像 ' + icoGo + '</a>'}
    </div>
    <div class="teams">${[0, 5].map((start, i) => `
      <div class="${i ? 'squad-foes' : 'squad-allies'}">
        <h3><b>${i ? '幻刺方' : '兽王方'}</b>${i ? '斧王拖住斯温，幻刺切后排' : '你带兵压塔，天怒接爆发'}</h3>
        <div class="team">${cast.slice(start, start + 5).map(card).join('')}</div>
      </div>`).join('')}</div>
  </section>`;
}
function home() {
  return `<section class="front" id="top">
 <div class="frontArt" aria-hidden="true"><div></div><i></i><img src="/ink/beastmaster.webp" alt=""></div>
 <div class="ministat"><b>败局</b><span>你是兽王</span><em>43 <i>:</i> 51</em><span>42:31</span></div>
 <h1>幻刺五杀前，<span>你们已被反超</span></h1>
 <p>18 到 20 分钟，你们连拆三塔，打回了优势。25 分钟拆完上二塔还想接团，你和尸王只换了斧王。${b('play:27:1659', '河道再折三人', 'inlineWave')}，经验、收入先后落后，最后才是${b('play:30:1831', '幻刺五杀', 'inlineWave')}。</p>
 <div class="first-call">${b('play:25:1513', ico('play',17) + '<time>25:13</time> 先看拆塔后这波', 'start-wave')}
 ${b('win', '这局怎么赢 ' + icoGo, 'winBtn')}</div>
 </section>
 <section class="tide" aria-label="六分钟内的局势变化">
 ${[[25, '收入领先', 'gold'],[28,'经验先落后','xp'],[29,'收入被反超','gold'],[31,'人头打平','kills']].map(([m,what,metric])=>{
   const s=ledger.samples[m];
   const kills=metric==='kills';
   const amount=kills ? s.us+' : '+s.them : sign(s[metric]);
   const label=kills ? '击杀' : metric==='xp' ? '经验差' : '累计收入差';
   return b('sample:'+m,'<time>'+m+'′</time><span>'+what+'</span><strong>'+amount+'</strong>',
     kills?'even':tone(s[metric]),'看 '+m+' 分钟走势，'+label+' '+amount);
 }).join('')}
 </section>
 <section class="winStrip"><h2>赢法</h2><p><b>推塔前集合，推掉就一起走。</b>像 18 分钟那样拆中转下。守坡时天怒能接伤害就吼，跟不上就留吼保斯温。</p></section>
 ${comparisonPanel()}
 <section id="trend"><div class="line trendTitle"><h2>局势怎么变的</h2>${b('tour', ico('play', 15) + '从头看', 'tour', '从头看八个回合')}</div>
 <div class="plotDeck"><div class="plotSide"><div class="line plotHead"><div class="legend"><b>兽王方领先</b><b>幻刺方领先</b></div>${b('zoom', ico('trend', 16) + '放大这段', 'quiet zoom')}</div>
 <div id="plot"></div><div class="line footplot">${b('basis', ico('info', 14) + '累计收入差', 'quiet')}<span>拖动曲线看数值</span></div></div>
 <div class="caption" id="perspective"></div>
 <div class="turns" role="group" aria-label="选择回合">${order
   .map((k) => {
     let s = D[k];
     return b(
       'choose:' + k,
       '<time>' + time(s.start) + '</time><i></i><strong>' + s.short + '</strong>',
       'turn',
       time(s.start) + ' ' + s.short,
     );
   })
   .join('')}</div></div></section>
 ${lineups(state.id)}`;
}
const capInfo = {
  10: [
    UD,
    '两路追平，先看你和谁打',
    '你和尸王在下路同时打剧毒，天怒去上路帮斯温。你的野猪先收掉剧毒，0.7 秒后上路也杀了死灵法。',
  ],
  18: [BM, '杀完去推，三座一塔全拿', '18:07 上塔倒，18:45 中塔倒。你击杀斧王后又和天怒、斯温一起拆下塔。'],
  25: [
    UD,
    '塔到手了，留下又打了二十秒',
    '你吼斧王时，斯温还在下，天怒大招还差 8 秒。最后你和尸王换了斧王一个。',
  ],
  27: [
    SV,
    '换掉幻刺时，就该再算一次',
    '天怒已死，你的吼还在冷却，斯温还有 92% 血。后面尸王、斯温、小仙女又陆续阵亡。28 分钟经验先落后了。',
  ],
  30: [
    PA,
    '人头打平，两个大哥差了六级',
    '你和斯温都在打斧王。幻刺贴到天怒脸上，0.8 秒就杀了他，接着拿下五杀。31:35 中二塔掉了，32:18 她又拿了盾。',
  ],
  33: [
    SK,
    '守中打成一换三，还有得打',
    '你和小仙女控住斧王，天怒接大先杀一个。又收死灵法和剧毒，虽丢了斯温，差距缩小了。',
  ],
  36: [
    AX,
    '二塔丢了，退到高地才打掉盾',
    '斯温和尸王已倒，你又被斧王控住。到高地，天怒、小仙女和高地塔才一起打到幻刺。',
  ],
  39: [
    SV,
    '斯温重新参战，又被幻刺击杀',
    '你回头接斯温，吼住斧王，幻刺还是切死了斯温。尸王换掉斧王后，斯温再次阵亡。40:13 中路高地塔倒下。',
  ],
};
function metrics(id) {
  const [a, z] = D[id].span.map((i) => ledger.samples[i]);
  const val = (s, k) => (k === 'k' ? s.us + ' 比 ' + s.them : sign(s[k]));
  return `<div class="balances"><b>${time(a.sec)} – ${time(z.sec)}<small>整分钟对照</small></b>${['gold', 'xp', 'k'].map((k, j) => `<div><small>${['收入差', '经验差', '比分'][j]}</small>${val(a, k)} <i>→</i> <strong class="${tone(z[k])}">${val(z, k)}</strong></div>`).join('')}</div>`;
}
function paired() {
  return `<div class="doublePanel"><h2>同样吼斧王，先看谁能接</h2><div class="duel">${duel(33)}${duel(39)}</div><p>先看天怒能不能跟，再看斯温还能不能自保。斧王真要截住退路，先吼他也有价值。</p></div>`;
}
function win() {
  return `<section class="plan"><div class="mountain"></div><div class="eyeline">兽王　/　这局怎么赢</div><h1>带兵逼他们来守，<br>打完看下一座塔。</h1>
 <p>你们有兽王带线，斯温拆塔，天怒和小仙女能配合控人。斧王能跳进来拖住斯温，控制一交，幻刺就能切天怒。<b>开之前先分好，谁先手，谁接幻刺。</b></p></section>
 <div class="planSteps">${[
   [
     18,
     '怎么把劣势打回来',
     '你和小仙女在中路拆塔。杀完斧王，你没继续找人，跟天怒和斯温转下。19:46 下一塔也掉了。',
     '看三路转塔',
   ],
   [
     25,
     '什么时候收',
     '25 分钟全队多打了 3,565 金，幻刺个人却比斯温多打了 887 金。斯温还在下，拿了上二塔就先撤，等他能到再打。',
     '看上路脱节',
   ],
   [
     33,
     '落后怎么接',
     '让对面上坡。小仙女先控，天怒能跟就吼前排。打完第一轮往队友靠，留一手接带盾的幻刺。',
     '看守中反打',
   ],
 ]
   .map(
     ([id, t, v, l]) =>
       `<article><time>${time(D[id].start)}</time><h2>${t}</h2><p>${v}</p>${go('play:' + id, l)}</article>`,
   )
   .join('')}</div>
 <div class="after">${go('play:30', '吼已经交了，怎么保天怒？')}${go('compare', '对照两次吼斧王')}</div>`;
}

let tourClock = 0,
  tourAt = -1;
const nearest = (i) => order.reduce((a, k) => (Math.abs(D[k].start - i) < Math.abs(D[a].start - i) ? k : a));
const maxIndex = ledger.samples.length - 1,
  rows = ledger.samples;

let scope = [0, 2551],
  painter = null;
function bounds() {
  const [from, to] =
    state.free && state.zoomAt != null
      ? [Math.max(0, state.zoomAt - 1), Math.min(43, state.zoomAt + 1)]
      : D[state.id].span;
  scope = state.zoom ? [Math.max(0, (from - 3) * 60), Math.min(2551, (to + 3) * 60)] : [0, 2551];
}
function plot() {
  const box = $('#plot');
  if (!box) return;
  bounds();
  const [lo, hi] = scope;
  const target = state.minute,
    mini = box.clientWidth < 510;
  const marks = order.filter((id) => D[id].start >= lo && D[id].start <= hi);
  const x = (t) => (100 * (t - lo)) / (hi - lo);
  const plotWidth = Math.max(130, box.clientWidth - (narrow.matches ? 68 : 95));
  const xPin = (id) => Math.max(3100 / plotWidth, Math.min(100 - 3100 / plotWidth, x(D[id].start)));
  const chosen = state.free ? null : state.id;
  let last = -100;
  const pins = marks.filter((id) => {
    if (!state.zoom && ![10, 18, 25, 30, 39].includes(id) && id !== state.id) return false;
    const pos = xPin(id);
    if (chosen && id !== chosen && Math.abs(pos - xPin(chosen)) * plotWidth < 6300) return false;
    if ((pos - last) * plotWidth < 6300 && id !== chosen) return false;
    last = pos;
    return true;
  });
  box.innerHTML = `<div class="readouts"><time id="clock"></time>${['经济差', '经验差', '人头'].map((v, i) => '<div>' + v + '<strong id="metric' + i + '"></strong></div>').join('')}</div>
 <div class="lines"><div class="pins">${pins.map((id) => b('choose:' + id, D[id].short, 'pin ' + (id === chosen ? 'now' : ''), time(D[id].start) + ' ' + D[id].short, `style="left:${xPin(id)}%"`)).join('')}</div>
 <div class="field"><canvas aria-hidden="true"></canvas><input aria-label="局内时间，方向键逐分钟调整" type="range" step="1" min="${lo}" max="${hi}" value="${rows[target].sec}" />
 <div class="guide"><i></i><i></i><i></i></div></div><div class="axis"></div></div>`;
  let cv = $('canvas', box),
    field = $('.field', box),
    control = $('input', box),
    w = field.clientWidth,
    h = field.clientHeight,
    ratio = Math.min(devicePixelRatio, 2);
  cv.width = w * ratio;
  cv.height = h * ratio;
  const ctx = cv.getContext('2d');
  ctx.scale(ratio, ratio);
  const step = state.zoom ? 2 : mini ? 10 : 5,
    ticks = [];
  for (let t = Math.ceil(lo / (step * 60)) * step * 60; t <= hi; t += step * 60)
    if (((hi - t) * w) / (hi - lo) > Math.max(48, w * 0.09)) ticks.push(t);
  $('.axis', box).innerHTML =
    ticks.map((t) => `<span style="left:${x(t)}%">${t / 60}′</span>`).join('') +
    '<span>' +
    time(hi) +
    '</span>';
  const px = (t) => (w * (t - lo)) / (hi - lo),
    rowH = h / 3;
  function vertical(t, col) {
    ctx.strokeStyle = col;
    ctx.beginPath();
    ctx.moveTo(px(t), 0);
    ctx.lineTo(px(t), h);
    ctx.stroke();
  }
  ticks.forEach((t) => vertical(t, '#665c4918'));
  const [a, z] = D[state.id].span;
  if (!state.free)
    field.style.background =
      'linear-gradient(90deg,transparent ' +
      x(a * 60) +
      '%,#b689401a ' +
      x(a * 60) +
      '% ' +
      x(z * 60) +
      '%,transparent ' +
      x(z * 60) +
      '%)';
  pins.forEach((id) => {
    ctx.setLineDash([2, 4]);
    vertical(D[id].start, '#47302440');
    ctx.setLineDash([]);
  });
  const scale = [];
  for (let i = 0; i < 3; i++) {
    const base = (i + 0.5) * rowH;
    const pts = rows
      .filter((r) => r.sec >= lo && r.sec <= hi && (i === 2 || r.gold != null))
      .map((r) => [r.sec, i === 0 ? r.gold : i === 1 ? r.xp : r.us - r.them]);
    if (i === 2) {
      let v = pts[0][1];
      pts.length = 1;
      for (const k of ledger.kills)
        if (k.t > lo && k.t <= hi) {
          pts.push([k.t, v]);
          v += k.side === 'us' ? 1 : -1;
          pts.push([k.t, v]);
        }
      pts.push([hi, v]);
    }
    const max = Math.max(1, ...pts.map((k) => Math.abs(k[1]))),
      py = (n) => base - (n * rowH * 0.435) / max;
    scale.push(py);
    ctx.strokeStyle = '#5f54364d';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, base);
    ctx.lineTo(w, base);
    ctx.stroke();
    for (let green of [true, false]) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, green ? base - rowH / 2 : base, w, rowH / 2);
      ctx.clip();
      ctx.beginPath();
      ctx.lineJoin = 'round';
      pts.forEach(([t, n], j) => ctx[j ? 'lineTo' : 'moveTo'](px(t), py(n)));
      ctx.lineWidth = 2.1;
      ctx.strokeStyle = green ? '#126658' : '#ab3524';
      ctx.stroke();
      ctx.lineTo(px(pts.at(-1)[0]), base);
      ctx.lineTo(px(pts[0][0]), base);
      ctx.closePath();
      ctx.fillStyle = green ? '#2370611a' : '#ae38181a';
      ctx.fill();
      ctx.restore();
    }
  }
  painter = (idx) => {
    const r = rows[idx],
      ts = time(r.sec),
      vs = [r.gold, r.xp, r.us - r.them],
      guide = $('.guide', box);
    const vals = [sign(r.gold), sign(r.xp), r.us + ' : ' + r.them];
    control.value = r.sec;
    control.setAttribute(
      'aria-valuetext',
      ts + '，累计收入差 ' + vals[0] + '，经验差 ' + vals[1] + '，人头 ' + vals[2],
    );
    guide.style.left = x(r.sec) + '%';
    $('#clock', box).textContent = ts;
    all('i', guide).forEach((el, i) => {
      el.hidden = vs[i] == null;
      if (!el.hidden) {
        el.style.top = scale[i](vs[i]) + 'px';
        el.className = tone(vs[i]);
      }
      const meter = $('#metric' + i, box);
      meter.className = tone(vs[i]);
      meter.textContent = vals[i];
    });
  };
  painter(target);
  const scrub = (second) => {
    stopTour();
    // The last sample is only 31 seconds after the previous one. Use the
    // same clock as the plot for pointer and keyboard input.
    state.minute = rows.reduce((best, r, i) =>
      Math.abs(r.sec-second) < Math.abs(rows[best].sec-second) ? i : best, 0);
    state.free = true;
    field.style.background = '';
    all('.pin.now', box).forEach((el) => el.classList.remove('now'));
    painter(state.minute);
    minuteNote();
  };
  control.oninput = () => scrub(Number(control.value));
  control.onkeydown = (e) => {
    const step = { ArrowLeft:-1, ArrowDown:-1, ArrowRight:1, ArrowUp:1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const sample = rows[state.minute + step];
    if (sample && sample.sec >= lo && sample.sec <= hi) scrub(sample.sec);
  };
  control.onpointerdown = stopTour;
  $('.zoom').innerHTML = ico('trend', 15) + (state.zoom ? '看全局' : '放大这段');
}
function showCap(animateIt = true) {
  const cap = $('#perspective');
  if (!cap) return;
  const id = state.id,
    d = D[id],
    [hero, h, copy] = capInfo[id];
  const foot =
    id === 30
      ? `<div class="levels">${[
          [PA, '幻刺', 21, 26],
          [SV, '斯温', 20, 20],
        ]
          .map(
            ([k, n, x, y]) =>
              `<div>${face(k)}<span>${n} <small>等级</small><b>${x} <i>→</i> ${y}</b></span></div>`,
          )
          .join('')}</div>`
      : `<div class="compareAmt">${['gold', 'xp'].map((k, i) => `<span>${i ? '经验差' : '收入差'} <b>${sign(rows[d.span[0]][k])} → ${sign(rows[d.span[1]][k])}</b></span>`).join('')}</div>`;
  cap.innerHTML = `<div class="line"><div class="eyeline"><time>${time(d.start)}</time>${d.place}</div><div class="arrows">${b('adj:-1', ico('left', 16), '', '上一波') + b('adj:1', icoGo, '', '下一波')}</div></div><h3>${h}</h3>${foot}<p>${copy}</p>
 <div class="line"><small>${id === 30 ? '等级对照　30:25 – 30:50' : d.span[0] + '′ – ' + d.span[1] + '′　整分钟'}</small>${peek(id, '回看这波', 'solid')}</div>`;
  all('.turn').forEach((e, j) => e.setAttribute('aria-pressed', order[j] === id));
  if (animateIt) animate(cap);
}
function minuteNote() {
  const r = rows[state.minute],
    p = rows[Math.max(0, state.minute - 1)],
    ks = ledger.kills.filter((k) => k.t > p.sec && k.t <= r.sec);
  const home = nearest(r.sec);
  const goals = [
    [1087.9, '拆上路一塔'],
    [1125.3, '拆中路一塔'],
    [1186.3, '拆下路一塔'],
    [1202, '丢中一塔'],
    [1468.7, '丢下一塔'],
    [1505.9, '拆上二塔'],
    [1559.4, '丢上一塔'],
    [1895.4, '丢中二塔'],
    [1938, '幻刺拿盾'],
    [2182.4, '丢上二塔'],
    [2203.2, '幻刺掉盾'],
    [2304.4, '丢下二塔'],
    [2413.5, '中路高地塔掉'],
    [2424.1, '中路两座兵营被拆'],
    [2458.5, '上路两座兵营被拆'],
    [2491.9, '下路两座兵营被拆'],
    [2551, '基地被拆'],
  ].filter((v) => v[0] > p.sec && v[0] <= r.sec);
  const log = [
    ...goals,
    ...ks.map((k) => [k.t, (names[k.killer] || '近战兵') + '击杀' + names[k.victim]]),
  ].sort((a, b) => a[0] - b[0]);
  $('#perspective').innerHTML =
    `<div class="line"><time>${time(p.sec)} – ${time(r.sec)}</time>${b('choose:' + state.id, '回到讲解', 'quiet')}</div><h3>${!r.sec ? '比赛开始' : r.us === r.them ? '比分打平' : (r.us > r.them ? '你们' : '对方') + '领先 ' + Math.abs(r.us - r.them) + ' 个人头'}</h3>
 <div class="log">${log.map(([t, v]) => `<div><time>${time(t)}</time>${v}</div>`).join('') || (r.sec ? (r.gold != null ? '这一段累计收入差变动 ' + sign(r.gold - p.gold) + ' 金，经验差变动 ' + sign(r.xp - p.xp) + '。' : '终局只有比分。') : '从 00:00 向右拖动，或用方向键查看每一分钟。')}</div>
 <div class="line"><small>附近的回合</small>${go('play:' + home, D[home].short)}</div>`;
  all('.turn').forEach((e) => e.setAttribute('aria-pressed', false));
}
function pickMoment(id, auto = false) {
  if (!auto) stopTour();
  const previous = $('.guide')?.style.left;
  state.free = false;
  state.zoomAt = null;
  state.id = id;
  state.minute = D[id].span[1];
  plot();
  showCap();
  if (!noFX && previous && $('.guide'))
    $('.guide').animate([{ left: previous }, { left: $('.guide').style.left }], {
      duration: 360,
      easing: 'ease-out',
    });
  if (narrow.matches) {
    const a = $('#perspective').getBoundingClientRect();
    if (a.top < 0 || a.bottom > innerHeight)
      $('.plotDeck').scrollIntoView({ block: 'center', behavior: noFX ? 'instant' : 'smooth' });
  }
}
function stopTour(reset = true) {
  if (typeof reset !== 'boolean') reset = true;
  clearTimeout(tourClock);
  tourClock = 0;
  if (reset) tourAt = -1;
  let el = $('.tour');
  if (el) {
    el.innerHTML = ico('play', 15) + (tourAt < 0 ? '从头看' : '继续看');
    el.setAttribute('aria-label', tourAt < 0 ? '从头看八个回合' : '继续看关键回合');
  }
}
function tour() {
  if (tourClock) {
    stopTour(false);
    return;
  }
  if (!$('.tour') || document.hidden) {
    stopTour();
    return;
  }
  state.zoom = false;
  pickMoment(order[++tourAt], true);
  if (tourAt >= 7) return stopTour();
  $('.tour').textContent = (noFX ? '下一波' : 'Ⅱ 暂停') + '　' + (tourAt + 1) + ' / 8';
  $('.tour').setAttribute('aria-label', noFX ? '下一波' : '暂停串讲');
  if (!noFX)
    tourClock = setTimeout(() => {
      tourClock = 0;
      tour();
    }, 8500);
}

const now = () => D[state.id];
let playback = null;
const dist = (a, b) => (a?.alive && b?.alive ? Math.round(Math.hypot(a.x - b.x, a.y - b.y)) : null);
const skill = (label, cd, live) =>
  !live ? '阵亡' : cd == null ? '' : label + ' ' + (cd === 0 ? '已好' : cd + ' 秒');
function roundPage() {
  const d = now(),
    id = state.id;
  return `<section class="round"><div class="roundHead"><div><div class="eyeline"><time>${time(d.start)}</time>${d.place}</div><h1>${d.title}</h1></div>
 <div class="roundLinks">${decisions[id] ? b('pauseAt:' + id, '停在 ' + time(decisions[id].at) + ' 看选择', 'link') : ''}${[33, 39].includes(id) ? b('compare', ico('compare', 16) + '两次吼对照', 'link') : ''}${b('jump:trend', ico('trend', 17) + '看走势', 'quiet')}</div></div>
 <div class="arena">
 <div class="film">
 <div class="line filmBar"><div><time id="now"></time><span>战术回放</span></div>${b('fullmap', state.full ? '只看关键人' : '看齐十人', 'quiet', '切换关键人与十人站位')}</div>
 <div class="board" id="mapPane"></div>
 <div id="measure"></div>
 <div class="controls">${b('roll', ico('play', 17) + '从头回放', 'roll')}<div class="ticks">${d.steps.map(([t, h], i) => b('seek:' + t, '<i></i><time>' + time(t) + '</time>', 'jumpTick', time(t) + ' ' + h)).join('')}</div></div>
 <div class="line boardFoot">${b('basis', '整秒采样 · 全图视角 ' + ico('info', 14), 'quiet')}<div>${b('one:-1', '−1 秒', 'nudge', '后退一秒')}${b('one:1', '+1 秒', 'nudge', '前进一秒')}${b('seek:' + d.start, '回到选择前', 'quiet')}</div></div>
 </div>
 <aside class="desk"><div id="callout" aria-live="polite"></div><div id="spells"></div>
 <section class="opinion"><h3>${d.best ? '这步值得保留' : '我会怎么打'}</h3><p class='lesson'>${d.lesson}</p>
 <div class="asks">${b('reply:ask', d.ask[0], 'op', '', 'aria-pressed="false"')}${d.alt ? b('reply:alt', d.alt[0], 'op', '', 'aria-pressed="false"') : ''}${b('note', notes[id] ? '查看我的补充' : '补充想法', 'note')}</div><div id="reply" aria-live="polite"></div></section></aside></div>
 <div class="follow"><strong>这波之后</strong><p>${d.out}</p></div>${metrics(id)}
 ${lineups(id, true)}<div class="after">${order[0] === id ? go('home', '回到整局') : go('play:' + order[order.indexOf(id) - 1], '上一波 · ' + D[order[order.indexOf(id) - 1]].short)}${id === 39 ? go('home', '看整局结论') : go('play:' + order[order.indexOf(id) + 1], '下一波 · ' + D[order[order.indexOf(id) + 1]].short)}</div></section>`;
}
// Roar is a targeted spell. Tie the ink mark to a real cast, never to
// inferred movement or an estimated area of effect. The board samples seconds.
function castMark(t, pos) {
  const hit = events[state.id][BM]?.find(e => e.ref.startsWith('casts:') &&
    e.label.startsWith('吼') && Math.ceil(e.t) === t);
  if (!hit) return '';
  const target = cast.find(k => hit.label === '吼' + names[k]);
  const from = pos[BM], to = pos[target];
  if (!from || !to) return '';
  const [x, y] = to;
  return `<g class="roarMark" fill="none" stroke="#8c5420" aria-hidden="true">
    <path d="M${from.join(' ')} L${x} ${y}" opacity=".26" stroke-width="5" stroke-linecap="round"/>
    <path class="roarLine" pathLength="1" d="M${from.join(' ')} L${x} ${y}" stroke-width="1.8"/>
    <g transform="translate(${x} ${y})">
      <path d="M-13 -2A13 13 0 0 1 11 -7M13 -3A13 13 0 0 1 -11 7" stroke-width="2.4" stroke-linecap="round"/>
      <circle class="roarRing" r="14" pathLength="100" stroke-dasharray="36 1 19 4 28 3 7 2" stroke-width="1.8"/>
      <circle class="roarRing echo" r="14" pathLength="100" stroke-dasharray="26 4 10 1 41 2 8 8"/>
    </g></g>`;
}

function mapDraw() {
  const el = $('#mapPane');
  if (!el) return;
  const t = state.t,
    f = frames[t],
    d = now();
  const castForMoment =
    state.id === 25 && t >= 1521 ? [BM, UD, AX, NE, SK, PA] :
    state.id === 30 && t < 1828
      ? [BM, SV, SK, PA, AX, NE]
      : state.id === 30 && t <= 1830
        ? [BM, SV, SK, PA, AX, VE]
        : state.id === 30 && t > 1842
          ? [BM, SV, SK, PA, DW, UD]
          : state.id === 36 && t <= 2156
            ? [BM, SV, SK, PA, AX, UD]
            : d.actors;
  const keys = state.full ? cast : castForMoment;
  const w = el.clientWidth,
    h = el.clientHeight,
    mid = w / 2,
    space = w < 450 ? 82 : 96;
  const camera =
    t >= 1831 && t <= 1834
      ? [1831, 1832, 1833, 1834]
      : t >= 2353 && t <= 2356
        ? [2353, 2354, 2355, 2356]
        : t >= 2007 && t <= 2010
          ? [2007, 2008, 2009, 2010]
          : [t];
  const trail = {
    1513: [SK, 1506],
    1519: [SK, 1506],
    1833: [PA, 1832],
    2008: [SK, 2007],
    2009: [SK, 2007],
    2010: [SK, 2007],
    2353: [BM, 2350],
    2354: [AX, 2352],
    2356: [PA, 2355],
  }[t];
  const alive = camera
    .flatMap((u) => keys.map((k) => frames[u][k]))
    .filter((p) => p.alive === true && p.x != null && p.y != null);
  if (trail) alive.push(frames[trail[1]][trail[0]]);
  const minX = Math.min(...alive.map((p) => p.x)),
    maxX = Math.max(...alive.map((p) => p.x)),
    minY = Math.min(...alive.map((p) => p.y)),
    maxY = Math.max(...alive.map((p) => p.y));
  const scale = Math.min(
      (w - space * 2 - 12) / Math.max(1500, maxX - minX),
      (h - 58) / Math.max(1200, maxY - minY),
    ),
    pos = {};
  const colors = ['#196255', '#ae3926'],
    stroke = (k) => colors[+(cast.indexOf(k) >= 5)];
  for (const k of keys) {
    const p = f[k];
    if (p.alive && p.x != null && p.y != null)
      pos[k] = [mid + (p.x - (minX + maxX) / 2) * scale, h / 2 - (p.y - (minY + maxY) / 2) * scale];
  }
  const rank = (a, b) => (pos[a]?.[0] ?? -Infinity) - (pos[b]?.[0] ?? -Infinity);
  const ordered = keys.slice().sort(rank),
    left = ordered.slice(0, keys.length / 2),
    right = ordered.slice(keys.length / 2);
  const pair =
    state.pair ||
    (state.id === 25 && t >= 1521 && t <= 1525 ? [UD,NE] : state.id === 30
      ? t < 1828
        ? [BM, NE]
        : t <= 1830
          ? [SV, VE]
          : t >= 1832 && t <= 1834
            ? [PA, SK]
            : t >= 1837 && t <= 1840
              ? [BM, UD]
              : t >= 1841
                ? [PA, DW]
                : d.pair
      : state.id === 39
        ? t === 2354
          ? [AX, SV]
          : t >= 2355
            ? [PA, SV]
            : d.pair
        : state.id === 36 && t >= 2197
          ? [PA, SK]
          : d.pair);
  let labels = '',
    dots = '',
    lines = '',
    selectedPath = '',
    sweep = '',
    change = '';
  if (trail) {
    const [k, u] = trail,
      other = frames[u],
      start = other[k],
      xy = pos[k],
      col = stroke(k);
    const x = mid + (start.x - (minX + maxX) / 2) * scale,
      y = h / 2 - (start.y - (minY + maxY) / 2) * scale;
    const before = dist(other[pair[0]], other[pair[1]]);
    if (before != null) change = '<em>' + num(before) + ' → </em>';
    if (xy) {
      const angle = (Math.atan2(xy[1] - y, xy[0] - x) * 180) / Math.PI;
      const len = Math.hypot(xy[1] - y, xy[0] - x);
      sweep = `<g transform="translate(${x} ${y}) rotate(${angle})" stroke="${col}" fill="none"><circle r="6" stroke-width="2" opacity=".7"/><path d="M5 0 H${len}" opacity=".12" stroke-width="9"/><path class="sweep" d="M5 0 H${len}" pathLength="1" stroke-width="2.3"/>${len > 37 ? '<path class="tip" d="M' + (len - 22) + ' -5 l8 5 -8 5" stroke-width="2.2" stroke-linecap="round"/>' : ''}</g>`;
    }
  }
  if (pos[pair[0]] && pos[pair[1]])
    selectedPath = `<path d="M${pos[pair[0]].join(' ')} L${pos[pair[1]].join(' ')}" stroke="#4a3827" stroke-width="1.8" stroke-dasharray="4 4"/>`;
  for (const [set, xx] of [
    [left, space / 2],
    [right, w - space / 2],
  ]) {
    set.sort((a, b) => (pos[a]?.[1] ?? Infinity) - (pos[b]?.[1] ?? Infinity));
    set.forEach((k, i) => {
      const p = f[k],
        yy = ((i + 0.5) * h) / set.length,
        xy = pos[k],
        color = stroke(k),
        who = k === BM ? '你' : names[k];
      if (xy) {
        const [x, y] = xy;
        lines += `<line x1="${xx + (xx < mid ? 1 : -1) * space * 0.21}" y1="${yy}" x2="${x}" y2="${y}" stroke="${color}" opacity=".42"/>`;
        dots += `<circle cx="${x}" cy="${y}" r="${pair.includes(k) ? 6 : 4.5}" fill="${color}" stroke="#fffaf1" stroke-width="1.4"/>`;
        if (pair.includes(k))
          dots += `<circle class="pulse" cx="${x}" cy="${y}" r="10" fill="none" stroke="${color}" stroke-width="1.1"/>`;
      }
      const label = !p.alive
        ? k === PA && state.t === 2204
          ? '掉盾'
          : p.alive === false
            ? '阵亡'
            : '未知'
        : p.pct == null
          ? '未知'
          : p.pct + '%';
      labels += `<div class="marker ${xy ? '' : 'dead'} ${set.length > 3 ? 'many' : ''}" style="color:${color};top:${yy}px;left:${xx}px">${face(k)}<small>${who} ${label}</small></div>`;
    });
  }
  const unit = [100, 250, 500, 1000, 2000, 5000].filter((v) => v * scale <= w * 0.19).at(-1);
  el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${time(state.t)} 存活英雄相对位置，点表示实际位置，头像为引线标注">${lines}${sweep}${selectedPath}${castMark(t, pos)}${dots}</svg>${labels}${unit ? `<span class="ruler" style="width:${unit * scale}px">${unit} 码</span>` : ''}`;
  const length = dist(f[pair[0]], f[pair[1]]);
  $('#measure').innerHTML =
    `<span>${names[pair[0]]} 到 ${names[pair[1]]}　${change}<b>${length == null ? '—' : num(length) + ' 码'}</b></span><small>${trail ? '空圈为 ' + time(trail[1]) + ' 站位' : length == null ? '阵亡后不计距离' : '圆点为位置 · 虚线量距'}</small>`;
}
function sceneText() {
  const t = state.t,
    d = now(),
    s = d.steps.find((e) => e[0] === t),
    f = frames[t],
    text = $('#callout'),
    nowT = time(t);
  syncLocation();
  const idx = d.steps.findLastIndex((e) => e[0] <= t);
  const notes = Object.entries(events[state.id])
    .flatMap(([k, a]) => a.filter((ev) => Math.floor(ev.t) === t).map((ev) => [ev.t, names[k] + ev.label]))
    .sort((a, b) => a[0] - b[0]);
  const distinct = new Map();
  for (const [a, v] of notes) {
    const key = a + '|' + (v.includes('击杀') ? '击杀' : v);
    if (!distinct.has(key) || (v.includes('击杀') && !v.includes('被'))) distinct.set(key, [a, v]);
  }
  const precise = [...distinct.values()]
    .map(([a, v]) => time(a) + ' ' + v)
    .slice(0, 3)
    .join('。');

  const lead = decisions[state.id]?.strip.find(([,at]) => Math.ceil(at)===t);
  const phrase = s ? s[2] : lead ? time(lead[1]) + ' ' + lead[2] + '。站位取动作后的整秒采样。' : precise || '这秒仅展示站位和状态。选下方的时间，看关键动作。';
  $('#now').textContent = nowT;
  text.innerHTML = `<div class="eyeline">${t === d.start ? '停在这里' : t < d.start ? '选择之前' : '接下来'}　${nowT}</div><h2>${s ? s[1] : lead ? names[lead[0]] + '的动作' : precise ? '这一秒的行动' : '两次动作之间'}</h2><p>${phrase}</p>`;
  if (t === 1850) {
    const list = ledger.kills.filter((e) => e.killer === PA && e.t >= 1833 && e.t < 1850);
    text.innerHTML +=
      '<div class="five">' +
      list
        .map(
          (k) =>
            '<div>' +
            face(k.victim) +
            '<small>' +
            (k.victim === BM ? '你' : names[k.victim]) +
            '</small><time>' +
            time(k.t) +
            '</time></div>',
        )
        .join('') +
      '</div>';
  }
  const lesson =
    t >= 1837 && t <= 1843
      ? '幻刺转头打尸王时，往侧面让开。30:37 到 30:41，光是她的狂战斧分裂就打了你 2,341 点。'
      : t >= 1824 && t <= 1827
        ? '这声吼能帮斯温拿下死灵法。关键是吼完谁管幻刺。队友能接，我就交。没人能接，就要考虑留吼。'
        : d.lesson;
  if ($('.lesson').textContent !== lesson) {
    $('.lesson').textContent = lesson;
    animate($('.lesson'), 3);
  }
  animate(text, 4);
  const lastHP = Object.fromEntries(all('#spells [data-hp]').map((e) => [e.dataset.hp, e.style.width]));
  const bars =
    t === 1839
      ? [BM, UD, PA]
      : t === 1832
        ? [BM, SK, PA]
        : state.id === 10
          ? [BM, UD, VE]
          : state.id === 18
            ? [BM, SK, SV]
            : state.id === 30 && t >= 1833
              ? [SK, SV, PA]
              : [BM, SK, SV];
  $('#spells').innerHTML = bars
    .map((k) => {
      const p = f[k],
        cd =
          k === BM
            ? skill('吼', p.roar, p.alive)
            : k === SK
              ? skill('大招', p.flare, p.alive)
              : k === SV
                ? skill('BKB', p.bkb, p.alive)
                : '';
      const bar = `<span class="hp"><i data-hp="${k}" style="width:${p.alive && p.pct != null ? p.pct : 0}%"></i></span>`;
      return `<div class="health">${face(k)}<div><b>${names[k]}</b><small>${p.alive ? (p.pct ?? '—') + '%' : '阵亡'}</small>${bar}</div><em>${p.alive ? cd || p.level + ' 级' : ''}</em></div>`;
    })
    .join('');
  if (!noFX)
    all('#spells [data-hp]').forEach((e) => {
      const old = lastHP[e.dataset.hp];
      if (old && old !== e.style.width)
        e.animate([{ width: old }, { width: e.style.width }], { duration: 360, easing: 'ease-out' });
    });
  all('.jumpTick').forEach((el, i) => {
    el.setAttribute('aria-pressed', s ? i === idx : false);
    el.classList.toggle('past', d.steps[i][0] <= t);
  });
  all('.nudge').forEach((el, i) => (el.disabled = !frames[t + (i ? 1 : -1)]));
  mapDraw();
}
function pause() {
  clearTimeout(playback);
  playback = null;
  let btn = $('.roll');
  if (btn) btn.innerHTML = ico('play', 15) + (noFX ? '下一步' : state.paused ? '继续' : '从头回放');
}
function seek(t) {
  if (!frames[t]) return;
  state.t = t;
  state.paused = false;
  pause();
  sceneText();
}
function roll() {
  const d = now(),
    n = d.steps.findIndex(([t]) => t > state.t);
  if (noFX) return seek(d.steps[Math.max(0, n)][0]);
  if (playback) {
    state.paused = true;
    pause();
    return;
  }
  if (!state.paused || n < 0) seek(d.steps[0][0]);
  state.paused = false;
  function next() {
    if (!$('.roll') || document.hidden) return pause();
    let j = d.steps.findIndex(([t]) => t > state.t);
    if (j < 0) return pause();
    $('.roll').textContent = 'Ⅱ 暂停';
    playback = setTimeout(() => {
      state.t = d.steps[j][0];
      sceneText();
      if (state.t === d.start) {
        state.paused = true;
        pause();
      } else next();
    }, 2500);
  }
  next();
}
function respond(v) {
  const id = state.id,
    d = now(),
    choice = d[v];
  if (!choice || !$('#reply')) return;
  if (customs[id] === v) delete customs[id];
  else {
    customs[id] = v;
    if (id === 30) {
      seek(v === 'alt' ? 1825 : 1831);
      if (narrow.matches)
        $('#callout').scrollIntoView({ block: 'center', behavior: noFX ? 'instant' : 'smooth' });
    }
  }
  showAnswer();
  if (customs[id] && $('#reply').getBoundingClientRect().bottom > innerHeight)
    $('#reply').scrollIntoView({ block: 'end', behavior: noFX ? 'instant' : 'smooth' });
}
function showAnswer() {
  const id = state.id,
    v = customs[id];
  all('.op').forEach((e) => e.setAttribute('aria-pressed', e.dataset.a === 'reply:' + v));
  const a = $('#reply');
  a.replaceChildren();
  if (v) {
    let p = document.createElement('p');
    p.textContent = D[id][v][1];
    a.appendChild(p);
  }
  if (notes[id]) {
    let p = document.createElement('p');
    p.className = 'memo';
    p.textContent = '我的想法　' + notes[id];
    a.appendChild(p);
  }
  animate(a);
}
function getNotes() {
  let d = now();
  dialog(
    '补充当时的想法',
    `<p>${time(d.start)} · ${d.place}</p><textarea aria-label="补充当时的想法" maxlength="280" placeholder="例如，我想替队友断一下追兵。"></textarea><p class="quiet">可以直接点回放里的选项换个角度听。文字暂存在当前页面，刷新即清空，不发送给模型。</p><div class="after">${b('clear', '清除', 'quiet')}${b('save', '记在这波旁边', 'solid')}</div>`,
  );
  $('textarea').value = notes[state.id] || '';
  $('textarea').focus();
}

let mode = 'home',
  heroKey = BM,
  stack = [],
  depth = 0;
function player(k) {
  const r = reviews[k],
    s = ledger.heroes[k],
    first = state.id;
  return `<section class="player"><div class="nameplate">${face(k)}<div><div class="eyeline">${s.side === 'us' ? '兽王方' : '幻刺方'}　·　${s.kills} / ${s.deaths} / ${s.assists}</div><h1>${names[k]} <small>${r.role}</small></h1><p>${r.job}</p></div></div>
 <div class="bioCards">${['good', 'change']
   .map((panel, i) => {
     const v = r[panel];
     return `<article><div class="eyeline ${i ? 'red' : 'teal'}">${i ? '值得改' : '做得好'}　${v.time}　${D[v.id].place}</div><h2>${v.title}</h2><p>${v.body}</p>${peek(v.id, '看这波的选择')}</article>`;
   })
   .join('')}</div></section>
 <section class="personal"><div class="line"><h2>${names[k]}的八个回合</h2>${go('play:' + first, '看本波站位', 'link myScene')}</div>
 <div class="myTabs">${order.map((i) => b('self:' + i, D[i].short, 'mine', '', `aria-pressed="${i === first}"`)).join('')}</div><div class="actions"></div></section>
 <div class="switcher">${cast.map((j) => b('hero:' + j, face(j) + names[j], 'switchHero', '看' + names[j], `aria-pressed="${j === k}"`)).join('')}</div>`;
}
function personal(id) {
  state.id = id;
  state.minute = D[id].span[1];
  state.free = false;
  syncLocation();
  all('.mine').forEach((el, i) => el.setAttribute('aria-pressed', order[i] === id));
  $('.myScene').dataset.a = 'play:' + id;
  const log = $('.actions');
  log.innerHTML = events[id][heroKey]
    .map(({ t, label }) => `<div><time>${time(t)}</time><span>${label}</span></div>`)
    .join('');
  animate(log);
}
function dialog(title, body) {
  pause();
  stopTour();
  dlg.innerHTML = `<div class="line"><h2 id="modalTitle">${title}</h2>${b('close', '关闭', 'quiet')}</div>${body}`;
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
}
function info(basis) {
  const match = 'https://www.opendota.com/matches/9100904020';
  if (basis)
    dialog(
      '数据怎么读',
      `<p>经济按全队累计收入差，经验按总经验差，都用兽王方减幻刺方。累计收入与实时净资产不同。三行分别缩放，同一行内比较高低。</p><p>每分钟有一个样本。比分按每次计分击杀累积，掉盾不计。终局 42:31 只有比分。选中的色带是整分钟对照，期间的收支还包括打钱等其他变化。</p><p>站位图按游戏坐标等比绘制，北朝上，取景随人物变化。点代表实际位置，头像是标注。虚线为两人直线距离，死后不计算。金色墨圈标出原始咆哮的目标，位置取施法后的整秒样本。墨圈大小不表示技能范围。空圈与实心点连成的箭头对比两次采样的位置，无法还原中间的实际路径。未显示的英雄可以切到「看齐十人」。</p><p>状态取整秒，事件保留录像的精度。冷却显示向上取整，「已好」只表示不在冷却，无法据此推断能否施法、视野或意图。全图回放与玩家当时所见可能不同。</p><a href="/ink/match-9100904020.csv" download>下载分钟数据</a>`,
    );
  else
    dialog(
      '关于这份复盘',
      `<p>本局以兽王为你的英雄。先对照两次吼，再查优势是怎么丢的。点任意一波能回到决定前，选择不同的意图可以看到不同解释。</p><p>对局 #9100904020 的中文精讲。动作来自解析后的录像、战报和同场分钟数据，教学判断按这局整理。全图回看不能证明玩家当时看得见谁，替代打法没有必胜保证。</p><p>这是事先整理的讲解。文字只在当前页面暂存，不会上传。</p><p>参考真人复盘方法</p><div class="sources">${[
        ['BV1BR1rz1EBX/?t=2295', '小苏 · 团战分工'],
        ['BV182SJzjEK5/?t=1150', '斯温 · 参战后何时走'],
        ['BV12s7v69E1F/?t=608', '建筑和肉山'],
        ['BV1PXti6DEac/?p=2&t=188', '紫苑 · 找玩家的正例'],
        ['BV1Ct411k72H/?t=462', 'BSJ · 为什么这样走'],
      ]
        .map(
          ([id, t]) =>
            `<a target="_blank" rel="noreferrer" href="https://www.bilibili.com/video/${id}">${t}</a>`,
        )
        .join(
          '',
        )}</div><div class="after">${b('basis', ico('info', 16) + ' 统计口径', 'link')}<a target="_blank" rel="noreferrer" href="${match}">查看战报</a></div>`,
    );
}
function pageName(screen) {
  return { home: '整局', win: '赢法', play: '这一波', hero: '英雄', compare: '对照' }[screen] || '整局';
}
function render() {
  $('header').innerHTML =
    `<a href='/?lang=zh' class='brand' aria-label='dota2.ai 首页'>${stamp}dota2.ai</a>` +
    `<nav aria-label="复盘章节">${b('home', '本局复盘', mode === 'home' ? 'navOn' : '')}${b('jump:trend', '局势转折')}${b('jump:squad', '十人复盘')}</nav><div class="meta"><small>#9100904020</small>${b('about', ico('info', 17) + '<span>说明</span>', '', '说明')}</div>`;
  $('header nav').append(gallery);
  $('footer').innerHTML =
    `<a href='/?lang=zh'>回首页复盘我的比赛 ${icoGo}</a>${b('motion', ico('motion', 17) + (noFX ? '开启动效' : '减少动效'), 'quiet', '', 'aria-pressed="' + noFX + '"')}`;
  const top =
    mode === 'home'
      ? ''
      : `<div class="crumb line">${b('back', ico('left', 18) + '返回' + pageName(stack[depth - 1]?.mode), 'link')}<span class="quiet">${mode === 'play' ? '兽王　/　关键回合' : mode === 'hero' ? '十人复盘' : mode === 'win' ? '阵容与打法' : '两波对照'}</span></div>`;
  main.innerHTML = top + { home, win, compare: paired, hero: () => player(heroKey), play: roundPage }[mode]();
  if (mode === 'home') {
    plot();
    state.free ? minuteNote() : showCap(false);
  } else if (mode === 'hero') personal(state.id);
  else if (mode === 'play') {
    sceneText();
    pause();
    showAnswer();
  }
  animate(main, 3);
}
function urlFor() {
  const h =
    mode === 'home'
      ? ''
      : mode === 'hero'
        ? 'hero/' + heroKey + '/' + state.id
        : mode === 'play'
          ? 'play/' + state.id + '/' + state.t
          : mode;
  return location.pathname + location.search + (h ? '#' + h : location.search ? '#home' : '');
}
function syncLocation() {
  if (urlFor() !== location.pathname + location.search + location.hash)
    history.replaceState({ depth }, '', urlFor());
}
function keep() {
  return {
    mode,
    state: { ...state },
    hero: heroKey,
    scroll: scrollY,
    focus: document.activeElement?.dataset.a,
  };
}
function loadSnap(s) {
  stopTour();
  pause();
  Object.assign(state, s.state);
  heroKey = s.hero;
  mode = s.mode;
  render();
  window.scrollTo(0, s.scroll || 0);
  const wanted = s.focus && all('[data-a]').find((b) => b.dataset.a === s.focus);
  (wanted || main).focus({ preventScroll: true });
}
function openPage(type, id, k, t, replace = false) {
  stopTour();
  pause();
  if (!replace) {
    stack.length = depth;
    stack[depth++] = keep();
  }
  mode = type;
  if (k) heroKey = k;
  if (id && D[id]) {
    state.id = id;
    state.minute = D[id].span[1];
    state.free = false;
    state.t =
      Number.isInteger(t) && frames[t] && t >= D[id].steps[0][0] - 1 && t <= D[id].steps.at(-1)[0] + 2
        ? t
        : D[id].start;
  }
  state.full = false;
  state.paused = false;
  state.pair = null;
  if (!replace) history.pushState({ depth }, '', urlFor());
  else history.replaceState({ depth }, '', urlFor());
  render();
  scrollTo(0, 0);
  main.focus({ preventScroll: true });
}
function returnTo() {
  if (depth > 0) {
    history.back();
    return;
  }
  openPage('home', null, null, null, true);
}
function jump(part) {
  if (mode !== 'home') openPage('home');
  const el = document.getElementById(part || 'top');
  if (el && part) el.scrollIntoView({ block: 'start', behavior: noFX ? 'instant' : 'smooth' });
  else scrollTo(0, 0);
}
function initURL() {
  const [page, y, z] = location.hash.slice(1).split('/'),
    k = page ? y : new URLSearchParams(location.search).get('hero');
  if (cast.includes(k) && (page === 'hero' || !page))
    openPage('hero', order.includes(+z) ? +z : 30, k, null, true);
  else if (page === 'play' && order.includes(+y)) openPage('play', +y, null, +z, true);
  else if (['compare', 'win'].includes(page)) openPage(page, null, null, null, true);
  else {
    mode = 'home';
    render();
    if (['squad', 'trend'].includes(page)) jump(page);
  }
}
function run(a) {
  const [act, y, z] = a.split(':'),
    id = +y;
  if (act === 'tour') {
    tour();
    return;
  }
  stopTour();
  if (!['roll', 'one', 'seek', 'fullmap'].includes(act) && playback) {
    state.paused = true;
    pause();
  }
  switch (act) {
    case 'pair':
      state.compare = id;
      all('.pair-option').forEach((el,i) => el.setAttribute('aria-pressed',i === id));
      $('.turn-pair .duel').innerHTML = comparisons[id].ids.map(duel).join('');
      break;
    case 'pauseAt':
      pauseCard(id);
      break;
    case 'weigh':
      explainChoice(id, z);
      break;
    case 'resumeAt':
      dlg.close();
      if (mode === 'play' && state.id === id) {
        seek(decisions[id].at);
        $('#mapPane').scrollIntoView({block:'center'});
      } else openPage('play',id,null,decisions[id].at);
      break;
    case 'sample':
      state.zoom = false;
      state.free = true;
      state.minute = id;
      plot();
      minuteNote();
      jump('trend');
      break;
    case 'home':
      jump();
      break;
    case 'jump':
      jump(y);
      break;
    case 'back':
      returnTo();
      break;
    case 'win':
    case 'compare':
      openPage(act);
      break;
    case 'hero':
      if (cast.includes(y)) openPage('hero', state.id, y, null, mode === 'hero');
      break;
    case 'play':
      openPage('play', id, null, +z);
      break;
    case 'choose':
      pickMoment(id);
      break;
    case 'adj':
      pickMoment(order[(order.indexOf(state.id) + id + 8) % 8]);
      break;
    case 'zoom':
      state.zoom = !state.zoom;
      state.zoomAt = state.free ? state.minute : null;
      plot();
      state.free ? minuteNote() : showCap(false);
      break;
    case 'roll':
      roll();
      break;
    case 'seek':
      seek(id);
      break;
    case 'one':
      seek(state.t + id);
      break;
    case 'fullmap':
      state.full = !state.full;
      $('[data-a=fullmap]').textContent = state.full ? '只看关键人' : '看齐十人';
      mapDraw();
      break;
    case 'reply':
      respond(y);
      break;
    case 'note':
      getNotes();
      break;
    case 'save':
    case 'clear':
      notes[state.id] = act === 'save' ? $('textarea').value.trim() : '';
      dlg.close();
      $('.note').textContent = notes[state.id] ? '查看我的补充' : '补充想法';
      showAnswer();
      break;
    case 'self':
      personal(id);
      break;
    case 'close':
      dlg.close();
      break;
    case 'about':
    case 'basis':
      info(act === 'basis');
      break;
    case 'motion':
      noFX = !noFX;
      setMotion();
      break;
  }
}
function setMotion() {
  document.body.classList.toggle('still', noFX);
  pause();
  stopTour();
  let btn = $('[data-a=motion]');
  btn.innerHTML = ico('motion', 17) + (noFX ? '开启动效' : '减少动效');
  btn.setAttribute('aria-pressed', noFX);
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-a]');
  if (btn) run(btn.dataset.a);
  else if (e.target === dlg && e.clientX < dlg.getBoundingClientRect().left) dlg.close();
});
document.addEventListener('keydown', (e) => {
  if (
    document.querySelector('dialog[open]') ||
    e.target.closest('dialog,textarea,input,select') ||
    e.altKey ||
    e.metaKey ||
    e.ctrlKey
  )
    return;
  if (e.key === 'Escape') {
    if (playback) {
      state.paused = true;
      pause();
    } else if (tourClock) stopTour(false);
    else if (mode !== 'home') returnTo();
    return;
  }
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const n = e.key === 'ArrowLeft' ? -1 : 1;
  if (mode === 'home') {
    e.preventDefault();
    run('adj:' + n);
    if ($('#trend').getBoundingClientRect().top > innerHeight * 0.6) jump('trend');
  }
  if (mode === 'play') {
    e.preventDefault();
    const times = now().steps.map((v) => v[0]);
    seek((n === 1 ? times.find((t) => t > state.t) : times.reverse().find((t) => t < state.t)) ?? state.t);
  }
});
let raf;
addEventListener('resize', () => {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    if (mode === 'home') plot();
    if (mode === 'play') mapDraw();
  });
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (playback) {
      state.paused = true;
      pause();
    }
    stopTour(false);
  }
});
reduced.addEventListener('change', () => {
  noFX = reduced.matches;
  setMotion();
});
history.scrollRestoration = 'manual';
addEventListener('popstate', (e) => {
  for (const modal of all('dialog[open]')) modal.close();
  stack[depth] = keep();
  if (e.state && Number.isInteger(e.state.depth) && stack[e.state.depth]) {
    depth = e.state.depth;
    loadSnap(stack[depth]);
  } else {
    pause();
    stopTour();
    stack.length = 0;
    depth = 0;
    initURL();
    history.replaceState({ depth }, '', location.href);
    scrollTo(0, 0);
  }
});
history.replaceState({ depth: 0 }, '', location.href);
initURL();
setMotion();
