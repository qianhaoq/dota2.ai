#!/usr/bin/env node
/**
 * Moves the Midway (PVE) data to the game files as they are upstream now, and says what is left for a person.
 *
 *   node scripts/midway-update.mjs                    to the newest commit that touched a file the generators read
 *   node scripts/midway-update.mjs --to <sha>         to that commit
 *   node scripts/midway-update.mjs --report <file>    also write the report as JSON
 *   node scripts/midway-update.mjs --body <file>      print a report written earlier as the pull request text
 *   node scripts/midway-update.mjs --needs <file> <n> print its list for a person as an issue, naming pull request n
 *
 * What it changes by itself is what follows from the files with no judgment:
 *   - the pin in midway-data.mjs, then catalog.json (midway-data.mjs), souvenirs.json (midway-souvenirs.mjs) and
 *     names.json (midway-names.mjs: what the game calls its units, abilities and items);
 *   - the rank labels of an augment whose numbers moved, when nothing but the magnitude did: as many values, the
 *     same signs, and the old label printed the old numbers;
 *   - a number a play tip quotes from its souvenir's tooltip, when the tooltip changed in numbers only, each old
 *     number became one new number, and the four languages of the tip quote it equally often;
 *   - CHECKED_ON, the event coach's version with its pin, and the revision in the docs' links.
 * What it leaves, and lists under `needs`: a tooltip the game reworded (it ships in English for the languages whose
 * published translation is not yet at the new wording, and its tip may no longer fit), a tip or a label that does
 * not pass the conditions above, and anything a generator's own check stops at — those checks are there because a
 * diagram, a room cue or a recommendation quotes the value. When a generator stops, nothing is changed at all.
 *
 * Exit 0 when the data is current or was moved, 2 when it could not be moved (the report says where it stopped).
 */
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gone, ranksOf, shownIn, table } from './midway-combat.mjs';
import { UPSTREAM, commitDate, newest, pinnedRevision, upstreamState } from './midway-drift.mjs';
import { numbersOf } from './midway-souvenirs.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const at = path => resolve(root, path);
const AFFIX = 'item_dark_carnival_affix_';
const LANGS = ['en', 'zh', 'ru', 'es'];
const DOCS = ['docs/MIDWAY.md', 'docs/MIDWAY_RUNS.md'];

/**
 * An augment's four rank labels with the game's new numbers where the old ones stand: the same signs and units.
 * `before` and `after` are the numbers the files give each rank, signed, in the order the label prints them.
 * @returns {{ labels: Array<string | null> } | { why: string }} `why` when this is not a change of magnitude alone.
 */
export function relabelRanks(labels, before, after) {
  const out = [];
  for (let i = 0; i < labels.length; i += 1) {
    const was = before[i], now = after[i];
    if (!was || !now || was.length !== now.length) return { why: '数值的个数变了' };
    const printed = was.some(n => n !== 0) ? was.map(Math.abs) : null;
    if (JSON.stringify(shownIn(labels[i])) !== JSON.stringify(printed)) return { why: '第 ' + (i + 1) + ' 档原来写的就不是旧文件里的数' };
    if (now.some((n, j) => n !== 0 && was[j] !== 0 && Math.sign(n) !== Math.sign(was[j]))) return { why: '有数值变了正负号' };
    if (!now.some(n => n !== 0)) { out.push(null); continue; }
    // A rank that printed nothing takes its signs and units from one that did.
    const parts = (labels[i] ?? labels.find(Boolean))?.split(' / ');
    if (!parts || parts.length !== now.length) return { why: '没有可以沿用符号和单位的旧写法' };
    const next = parts.map((part, j) => {
      const m = part.match(/^([−+]?)\d+(?:\.\d+)?(%|s)?$/);
      return m ? m[1] + Math.abs(now[j]) + (m[2] ?? '') : null;
    });
    if (next.includes(null)) return { why: '旧写法不只是带符号和单位的数字' };
    out.push(next.join(' / '));
  }
  return { labels: out };
}

/**
 * The augment table against the affix tables of the old and the new revision (name → record, as `table` reads
 * them), and the augments some plan recommends.
 *   moved    labels that follow the numbers;
 *   unread   augments whose values changed in more than magnitude: they keep their name and lose their numbers
 *            until a person has read the new ones (unknown, not the old numbers);
 *   retired  augments that left the game and that no plan recommends: kept, marked, for the runs that socketed one;
 *   blocked  augments that left the game while a plan still recommends them: the plan needs a person first.
 */
export function relabelAugments(options, before, after, recommended = new Set()) {
  const moved = [], unread = [], retired = [], blocked = [];
  for (const [id, entry] of Object.entries(options)) {
    if (entry.retired || !entry.targets?.length) continue;
    const name = AFFIX + entry.key, old = before.get(name), now = after.get(name);
    if (gone(now)) {
      (recommended.has(Number(id)) ? blocked : retired).push({ id, augment: entry.key, why: '游戏文件里已经没有它' });
      continue;
    }
    if (!entry.values) continue;
    if (!old) { unread.push({ id, augment: entry.key, why: '旧文件里没有它' }); continue; }
    const a = ranksOf(Number(id), old), b = ranksOf(Number(id), now);
    const ranks = ({ fields, order }) => entry.values.map((_, i) => order.map(k => fields[k]?.[i] ?? NaN));
    // Which fields of which skill or souvenir, before how large: the same four numbers under another field name are
    // another effect, and the label names the old one.
    const sameShape = a.fields.length === b.fields.length && a.values.length === b.values.length
      && a.values.every(([group, map], g) => b.values[g][0] === group && JSON.stringify([...map.keys()]) === JSON.stringify([...b.values[g][1].keys()]));
    if (sameShape && JSON.stringify(a.fields) === JSON.stringify(b.fields)) continue;
    const result = sameShape ? relabelRanks(entry.values, ranks(a), ranks(b)) : { why: '字段变了' };
    if (result.why) unread.push({ id, augment: entry.key, why: result.why });
    else if (JSON.stringify(result.labels) !== JSON.stringify(entry.values)) moved.push({ id, augment: entry.key, from: entry.values, to: result.labels });
  }
  return { moved, unread, retired, blocked };
}

/**
 * augments.json with those entries rewritten: each stays on its own line, as the file is written.
 * @param {string} text
 * @param {{ moved?: Array<{ id: string, from: unknown, to: unknown }>, unread?: Array<{ id: string }>, retired?: Array<{ id: string }> }} changes
 */
export function writeAugments(text, { moved = [], unread = [], retired = [] }) {
  const lines = text.split('\n');
  const rewrite = (id, change) => {
    const at = lines.findIndex(line => line.trimStart().startsWith(JSON.stringify(id) + ': {"key"'));
    const [, lead, body, tail] = lines[at]?.match(/^(\s*"\d+": )(\{.*\})(,?)$/) ?? [];
    if (lead === undefined) throw Error('augments.json: no line of its own for ' + id);
    lines[at] = lead + JSON.stringify(change(JSON.parse(body))) + tail;
  };
  for (const { id, from, to } of moved) {
    rewrite(id, (entry) => {
      if (JSON.stringify(entry.values) !== JSON.stringify(from)) throw Error('augments.json: ' + id + ' no longer has the labels it was read with');
      return { ...entry, values: to };
    });
  }
  for (const { id } of unread) rewrite(id, ({ values, ...entry }) => ({ ...entry, unread: true }));
  for (const { id } of retired) rewrite(id, ({ values, ...entry }) => ({ ...entry, retired: true }));
  return lines.join('\n');
}

const mask = text => text.replace(/\d+(?:\.\d+)?/g, '#');
/** Old number → new number between two spellings of one English tooltip. Null when the wording differs or one old number became two. */
export function numberMap(before, after) {
  if (mask(before) !== mask(after)) return null;
  const from = numbersOf(before), to = numbersOf(after), next = new Map();
  for (const [i, n] of from.entries()) {
    if (next.has(n) && next.get(n) !== to[i]) return null;
    next.set(n, to[i]);
  }
  for (const [n, m] of next) if (n === m) next.delete(n);
  return next;
}

/**
 * A play tip in its languages against its souvenir's English tooltip before and after.
 * @returns {{ tip: Record<string, string>, quoted: string[] } | { why: string }} the tip with the new numbers where
 *   it quoted the old ones (`quoted` lists them, empty when it quoted none), or why a person has to read it.
 */
export function retip(tip, before, after) {
  if (before === after) return { tip, quoted: [] };
  const next = numberMap(before, after);
  if (!next) return { why: mask(before) === mask(after) ? '同一个旧数字对应两个新数字' : '说明改写了' };
  const count = (text, n) => numbersOf(text).filter(x => x === n).length;
  const quoted = [...next.keys()].filter(n => LANGS.some(lang => count(tip[lang] ?? '', n)));
  for (const n of quoted) {
    if (new Set(LANGS.map(lang => count(tip[lang] ?? '', n))).size !== 1) return { why: '几种语言引用 ' + n + ' 的次数不一样' };
    // The new number must not already be in the tip as something else: after the change the two could not be told apart.
    if (LANGS.some(lang => count(tip[lang] ?? '', next.get(n)))) return { why: '提示里本来就有 ' + next.get(n) + '，而 ' + n + ' 要改成它' };
  }
  const moved = Object.fromEntries(Object.entries(tip).map(([lang, text]) => [lang, text.replace(/\d+(?:[.,]\d+)?/g, (raw) => {
    const m = next.get(String(Number(raw.replace(',', '.'))));
    return m === undefined ? raw : raw.includes(',') ? m.replace('.', ',') : m;
  })]));
  return { tip: moved, quoted };
}

/** plays.json with some tips replaced. The file is plain two-space JSON; anything else is not rewritten blind. */
export function writeTips(text, tips) {
  const plays = JSON.parse(text);
  if (JSON.stringify(plays, null, 2) + '\n' !== text) throw Error('plays.json is not laid out as JSON.stringify(…, null, 2) writes it');
  for (const [key, tip] of Object.entries(tips)) {
    if (!plays[key]) throw Error('plays.json: no tip for ' + key);
    plays[key] = tip;
  }
  return JSON.stringify(plays, null, 2) + '\n';
}

/** The last UTC day a revision covers in full: the day before its commit. */
export const coveredDay = commitTime => new Date(Date.parse(commitTime.slice(0, 10) + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);

/** What moved between two souvenirs.json: per souvenir, the English tooltip then and now, and whether only numbers differ. */
export function souvenirChanges(before, after) {
  const changes = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[key], b = after[key];
    if (!a || !b) { changes.push({ key, kind: a ? 'removed' : 'added' }); continue; }
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const map = numberMap(a.text.en, b.text.en);
    changes.push({
      key, kind: a.text.en === b.text.en ? 'rows' : map ? 'numbers' : 'reworded',
      ...(map?.size ? { numbers: [...map].map(([n, m]) => n + ' → ' + m) } : {}),
      // A language without a text of its own shows the English one.
      english: LANGS.slice(1).filter(lang => !b.text[lang] && a.text[lang]),
    });
  }
  return changes;
}

/** What a stopped generator said, without Node's stack: the message and what it compared. */
const excerpt = (error) => {
  const lines = error.trim().split('\n').filter(line => !/^\s+at |^node:internal|^\s*\^|triggerUncaughtException|^Node\.js v/.test(line) && line.trim());
  const from = Math.max(0, lines.findIndex(line => /Error/.test(line)));
  return lines.slice(from, from + 14).join('\n');
};

/**
 * What the update leaves for a person, from what each step found: the augments it could not relabel, the souvenirs
 * that came or went, the tips under a tooltip it could not follow, and the generator's own lists — every text shown
 * in English for want of a translation (not only the ones that fell back in this run), and the hand translations
 * the game has reworded past.
 */
export function needsFrom({ labels, souvenirs, reread, generator }) {
  return [
    ...labels.unread.map(n => ({ augment: n.augment, why: '数值的结构变了（' + n.why + '），页面先不显示它的档位数字、标「数值待核对」：读新数值，补回 `values`（必要时改效果名），去掉 `unread`' })),
    ...labels.retired.map(n => ({ augment: n.augment, why: '已从游戏移除，标为 `retired`（没有打法推荐它）' })),
    ...souvenirs.filter(s => s.kind === 'added' || s.kind === 'removed').map(s => ({ souvenir: s.key, why: s.kind === 'added' ? '新纪念品，还没有打法提示' : '已从游戏移除' })),
    ...(generator.english ?? []).map(entry => ({ what: entry, why: '这种语言还没有当前措辞的译文，页面显示英文原文' })),
    ...(generator.stale ?? []).map(entry => ({ what: entry, why: '`midway-souvenirs.mjs` 里手写的译文或行名对应的英文已改，现在不生效：按新的英文重写' })),
    ...reread.map(n => ({ souvenir: n.key, why: '打法提示可能已不符（' + n.why + '），没有自动改' })),
  ];
}

/** The pull request text, or the note for the issue when nothing could be moved. */
export function updateBody(report) {
  const link = sha => '[`' + sha.slice(0, 8) + '`](https://github.com/' + UPSTREAM + '/commit/' + sha + ')';
  if (report.current) return 'PVE 数据的固定版本 ' + link(report.from) + ' 已是上游最新，无需更新。';
  if (report.stopped) {
    return [
      '**自动更新没有完成**：从 ' + link(report.from) + ' 到 ' + link(report.to) + ' 时停在 `' + report.stopped.step + '`，数据原样未动。',
      '',
      '```text', excerpt(report.stopped.error), '```',
      '',
      '这类检查是有意设的：页面上的示意图、房间提示或推荐引用了这个值，要人读过之后再改。',
    ].join('\n');
  }
  const list = (title, rows) => rows.length ? ['', '### ' + title, '', ...rows.map(row => '- ' + row)] : [];
  const kinds = { numbers: '数值变了', reworded: '说明改写了', rows: '下方数值行变了', added: '新增', removed: '已移除' };
  return [
    '## 变更说明 | What Changed',
    '',
    'PVE（迷乱奇境）数据的固定版本从 ' + link(report.from) + ' 移到 ' + link(report.to) + '（' + report.date.slice(0, 16).replace('T', ' ') + ' UTC）。'
      + '由 `.github/workflows/midway-drift.yml` 跑 `node scripts/midway-update.mjs` 生成，[上游这段改动](https://github.com/' + UPSTREAM + '/compare/' + report.from + '...' + report.to + ')。',
    '',
    '页面核对日期 `CHECKED_ON` ' + report.checkedOn.from + ' → ' + report.checkedOn.to + '；专区问答版本 ' + report.version.from + ' → ' + report.version.to + '（数据是它读的内容，随数据一起升）。',
    ...list('纪念品（' + report.souvenirs.length + ' 件有变化）', report.souvenirs.map(s => '`' + s.key + '`：' + kinds[s.kind] + (s.numbers ? '（' + s.numbers.join('，') + '）' : '')
      + (s.english?.length ? '；' + s.english.join('/') + ' 暂时显示英文原文' : ''))),
    ...list('强化的档位数值（' + report.augments.length + ' 条按新数值改写）', report.augments.map(a => '`' + a.augment + '`：' + a.from.join('｜') + ' → ' + a.to.join('｜'))),
    ...list('打法提示里引用的数字（' + report.tips.length + ' 条随说明改写）', report.tips.map(t => '`' + t.key + '`：' + t.numbers.join('，'))),
    ...list('需要人读的（' + report.needs.length + ' 项）', report.needs.map(n => '**`' + (n.souvenir ?? n.augment ?? n.what) + '`**：' + n.why)),
    ...(report.needs.length ? [] : ['', '没有需要人读的项：这次只有数值变化。']),
    '',
    '## 测试情况 | How Tested',
    '',
    '两个生成脚本在新版本上重新跑过（`midway-data.mjs` 连带核对推荐强化、房间轮换和 Boss 数值）；工作流随后跑类型检查、构建和全部测试，没过的话这个 PR 会是草稿。',
    '',
    '🤖 Generated by `scripts/midway-update.mjs`',
  ].join('\n');
}

/** The issue that outlives the pull request: what the update left for a person, and how each is closed. */
export function needsBody(report, pr) {
  const link = sha => '[`' + sha.slice(0, 8) + '`](https://github.com/' + UPSTREAM + '/commit/' + sha + ')';
  return [
    'PVE 数据已由 #' + pr + ' 自动跟到游戏文件 ' + link(report.to) + '。数值都是新的；下面这些要读了新文件才能写，自动更新没有动（或先按「未知」处理）：',
    '',
    ...report.needs.map(n => '- [ ] **`' + (n.souvenir ?? n.augment ?? n.what) + '`**：' + n.why),
    '',
    '怎么改：`docs/MIDWAY.md` 的「Updating and checking the data」。说明的译文写进 `scripts/midway-souvenirs.mjs` 的 `CORRECTIONS`（用游戏自己的占位符），打法提示改 `lib/data/midway/plays.json`（四种语言），强化改 `lib/data/midway/augments.json`。',
    '[上游这段改动](https://github.com/' + UPSTREAM + '/compare/' + report.from + '...' + report.to + ')',
  ].join('\n');
}

async function download(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw Error(url + ' ' + response.status);
  return response.text();
}
const affixes = async (revision) => {
  const npc = 'https://raw.githubusercontent.com/' + UPSTREAM + '/' + revision + '/game/dota_addons/dark_carnival/scripts/npc/npc_';
  return new Map((await Promise.all(['items_affixes', 'items_souvenir_affixes'].map(name => download(npc + name + '.txt')))).flatMap(raw => [...table(raw)]));
};
const run = (script, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [at(script), ...args], { cwd: root, encoding: 'utf8' });
  return { ok: status === 0, out: (stdout ?? '') + (stderr ?? '') };
};
/** Every file this run has touched, as it was: a run that cannot finish puts them all back. */
const saved = new Map();
const edit = async (path, change) => {
  const before = await readFile(at(path), 'utf8'), after = change(before);
  if (!saved.has(path)) saved.set(path, before);
  if (after !== before) await writeFile(at(path), after);
};
const restore = async () => { for (const [path, text] of saved) await writeFile(at(path), text); };
/** Replaces the one match of `pattern`, and fails when the file no longer has it: a pin that is not found is not moved. */
const swap = (path, pattern, value) => edit(path, (text) => {
  if ((text.match(new RegExp(pattern.source, 'g')) ?? []).length !== 1) throw Error(path + ' no longer has exactly one ' + pattern);
  return text.replace(pattern, value);
});

async function main() {
  const arg = name => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
  if (arg('--body')) return console.log(updateBody(JSON.parse(await readFile(arg('--body'), 'utf8'))));
  if (arg('--needs')) return console.log(needsBody(JSON.parse(await readFile(arg('--needs'), 'utf8')), process.argv[process.argv.indexOf('--needs') + 2]));
  const from = await pinnedRevision();
  const target = arg('--to') ? { sha: arg('--to'), date: await commitDate(arg('--to')) } : newest((await upstreamState(from)).changed);
  const finish = async (report, code = 0) => {
    if (arg('--report')) await writeFile(arg('--report'), JSON.stringify(report, null, 2) + '\n');
    console.log(updateBody(report));
    process.exitCode = code;
  };
  if (!target || target.sha === from) return finish({ current: true, from });
  if (!/^[0-9a-f]{40}$/.test(target.sha)) throw Error('Not a full commit id: ' + target.sha);

  const read = async path => JSON.parse(await readFile(at(path), 'utf8'));
  const before = { souvenirs: (await read('lib/data/midway/souvenirs.json')).souvenirs, augments: await read('lib/data/midway/augments.json') };
  const stop = async (step, error) => {
    await restore();
    return finish({ from, to: target.sha, date: target.date, stopped: { step, error } }, 2);
  };
  // The generators write these themselves.
  for (const path of ['lib/data/midway/catalog.json', 'lib/data/midway/souvenirs.json', 'lib/data/midway/names.json']) await edit(path, text => text);

  // 1. The pin, and the augment labels the catalog's own check will hold to the new files.
  await edit('scripts/midway-data.mjs', (text) => {
    if (text.split("const revision = '" + from + "';").length !== 2) throw Error('midway-data.mjs is not pinned to ' + from);
    return text.replace("const revision = '" + from + "';", "const revision = '" + target.sha + "';");
  });
  const plans = await read('lib/data/midway/plans.json');
  const recommended = new Set(Object.values(plans).flatMap(plan => [...plan.augments.flat(), ...plan.specials]));
  const labels = relabelAugments(before.augments.options, await affixes(from), await affixes(target.sha), recommended);
  if (labels.blocked.length) return stop('lib/data/midway/plans.json', labels.blocked.map(n => '有打法还在推荐 ' + n.augment + '，而' + n.why + '：先改 plans.json。').join('\n'));
  await edit('lib/data/midway/augments.json', text => writeAugments(text, labels));

  // 2. The generators. Either stopping leaves everything as it was.
  const catalog = run('scripts/midway-data.mjs');
  if (!catalog.ok) return stop('scripts/midway-data.mjs', catalog.out);
  // The generator's own lists, as it wrote them: what a failed run printed is Node's rendering of an error, not data.
  const listed = resolve(tmpdir(), 'midway-souvenirs-' + process.pid + '.json');
  const tooltips = run('scripts/midway-souvenirs.mjs', '--report', listed);
  const generator = await readFile(listed, 'utf8').then(JSON.parse, () => null);
  await rm(listed, { force: true });
  // A hand translation the game has reworded past is reported and the run fails, by design; the file is written, in
  // English there. Any other failure is one of the generator's checks.
  if (!generator || (!tooltips.ok && !generator.stale?.length)) return stop('scripts/midway-souvenirs.mjs', tooltips.out);
  // The game's own names, read at the new pin and against the new catalog. A unit the game renamed ships in English
  // until the mirror with the other languages has the same name: nothing here is for a person to translate.
  const naming = run('scripts/midway-names.mjs');
  if (!naming.ok) return stop('scripts/midway-names.mjs', naming.out);

  // 3. Tips that quote their tooltip.
  const after = (await read('lib/data/midway/souvenirs.json')).souvenirs;
  const souvenirs = souvenirChanges(before.souvenirs, after);
  const plays = await read('lib/data/midway/plays.json');
  const tips = {}, quoted = [], reread = [];
  for (const change of souvenirs) {
    const { key } = change;
    if (change.kind === 'added' || change.kind === 'removed' || !plays[key]) continue;
    const result = retip(plays[key], before.souvenirs[key].text.en, after[key].text.en);
    if (result.why) reread.push({ key, why: result.why });
    else if (result.quoted.length) { tips[key] = result.tip; quoted.push({ key, numbers: result.quoted.map(n => n + ' → ' + numberMap(before.souvenirs[key].text.en, after[key].text.en).get(n)) }); }
  }
  const needs = needsFrom({ labels, souvenirs, reread, generator });
  if (Object.keys(tips).length) await edit('lib/data/midway/plays.json', text => writeTips(text, tips));

  // 4. The day the data is good for, the coach's version with its pin, and the links in the docs.
  const day = coveredDay(target.date);
  let checkedOn, version;
  await swap('lib/agent/midway/guide.js', /export const CHECKED_ON = '(\d{4}-\d\d-\d\d)';/, (_, was) => {
    checkedOn = { from: was, to: was > day ? was : day };
    return "export const CHECKED_ON = '" + checkedOn.to + "';";
  });
  await swap('lib/agent/midway/advisor.js', /export const MIDWAY_ADVISOR_VERSION = (\d+);/, (_, was) => {
    version = { from: Number(was), to: Number(was) + 1 };
    return 'export const MIDWAY_ADVISOR_VERSION = ' + version.to + ';';
  });
  const pin = run('scripts/midway-pin.mjs');
  if (!pin.ok || !/^[0-9a-f]{64}$/.test(pin.out.trim())) throw Error('midway-pin.mjs: ' + pin.out);
  await swap('src/utils/agentPromptPin.test.ts', /midwayVersion: \d+,\n(\s*)midway: '[0-9a-f]{64}',/, (_, indent) => 'midwayVersion: ' + version.to + ',\n' + indent + "midway: '" + pin.out.trim() + "',");
  for (const path of DOCS) {
    await edit(path, text => text.split(from).join(target.sha)
      .replace('The separate event advisor is at version ' + version.from + '.', 'The separate event advisor is at version ' + version.to + '.'));
  }
  return finish({ from, to: target.sha, date: target.date, checkedOn, version, souvenirs, augments: labels.moved, tips: quoted, needs });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { await main(); } catch (error) {
    await restore();
    throw error;
  }
}
