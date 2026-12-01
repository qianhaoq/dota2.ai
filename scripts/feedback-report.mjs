#!/usr/bin/env node
/**
 * What readers said about the findings of their reviews: right, wrong, not useful — overall, by prompt version,
 * and for the finding the page leads with. No model, no network: it reads a directory of the records the site
 * keeps under agent/feedback/ (lib/agent/feedback.js).
 *
 *   gcloud storage cp -r gs://<bucket>/agent/feedback ./feedback
 *   node scripts/feedback-report.mjs ./feedback [--json out.json] [--list 40] [--include-internal] [--markdown] [--markdown-out audit.md]
 *
 * --list N: how many of the newest "wrong" / "not useful" words to print (default 20).
 * --include-internal: include records tagged `internal: true` (excluded by default).
 * --markdown: print an issue-ready Markdown audit report (grouped wrong:fact clusters) to stdout.
 * --markdown-out <file>: write the Markdown audit report to <file>.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatFeedbackAuditMarkdown, summarizeFeedback } from '../lib/agent/feedback.js';

const args = process.argv.slice(2);
const valueFlags = new Set(['--json', '--list', '--markdown-out']);
const opts = {};
let markdownStdout = false;
let includeInternal = false;
let dir = null;
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--markdown') { markdownStdout = true; continue; }
  if (a === '--include-internal') { includeInternal = true; continue; }
  if (valueFlags.has(a)) {
    if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
      console.error(`missing value for ${a}`);
      process.exit(2);
    }
    opts[a] = args[i + 1];
    i += 1;
    continue;
  }
  if (a.startsWith('--')) {
    console.error(`unknown option: ${a}`);
    process.exit(2);
  }
  if (!dir) dir = a;
}
if (!dir) { console.error('usage: node scripts/feedback-report.mjs <dir of feedback records> [--json out.json] [--list N] [--include-internal] [--markdown] [--markdown-out audit.md]'); process.exit(2); }
const list = opts['--list'] != null && Number.isInteger(Number(opts['--list'])) && Number(opts['--list']) >= 0 ? Number(opts['--list']) : 20;

let files; try { files = readdirSync(dir).filter((f) => !f.startsWith('.')); } catch { console.error(`cannot read ${dir}`); process.exit(3); }
const records = []; let unreadable = 0;
for (const f of files) { try { records.push(JSON.parse(readFileSync(join(dir, f), 'utf8'))); } catch { unreadable += 1; } }
const s = summarizeFeedback(records, { includeInternal });
if (opts['--json']) writeFileSync(opts['--json'], `${JSON.stringify(s, null, 2)}\n`);
if (opts['--markdown-out']) writeFileSync(opts['--markdown-out'], formatFeedbackAuditMarkdown(s, { list, files: files.length, unreadable }));

if (markdownStdout) {
  process.stdout.write(formatFeedbackAuditMarkdown(s, { list, files: files.length, unreadable }));
} else {
  const rate = (t) => (t.right_rate == null ? '–' : `${Math.round(t.right_rate * 100)}%`);
  const reasons = (t) => Object.entries(t.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || '–';
  const row = (label, t) => `| ${label} | ${t.n} | ${t.right} | ${t.wrong} | ${t.useless} | ${rate(t)} | ${reasons(t)} |`;
  console.log(`${files.length} file(s): ${s.all.n} word(s) on findings, ${s.skipped} not a feedback record, ${s.internal_excluded} internal excluded, ${unreadable} unreadable`);
  console.log('\n| | said | right | wrong | not useful | right rate | reasons |\n|---|---|---|---|---|---|---|');
  console.log(row('all findings', s.all));
  console.log(row('the first finding', s.first_finding));
  for (const v of s.by_prompt_version) console.log(row(v.prompt_version == null ? 'version not recorded' : `p${v.prompt_version}`, v));
  if (s.wrong_fact_audit.length) {
    console.log(`\nwrong:fact audit (${s.wrong_fact_audit.length} grouped cluster(s)):`);
    for (const g of s.wrong_fact_audit) {
      console.log(`  x${g.count}  p${g.prompt_version ?? '?'}  ${g.title}  refs=[${g.refs.join(', ')}]  matches=[${g.match_ids.join(', ')}]`);
      if (Array.isArray(g.comments) && g.comments.length) {
        for (const c of g.comments) console.log(`      note: ${c.replace(/\r?\n/g, ' ')}`);
      }
    }
  }
  if (list && s.not_right.length) {
    console.log(`\nNot right, newest first (${Math.min(list, s.not_right.length)} of ${s.not_right.length}):`);
    for (const r of s.not_right.slice(0, list)) {
      console.log(`  ${String(r.at).slice(0, 16)}  ${r.match_id} ${r.hero} ${r.lang} p${r.prompt_version ?? '?'}${r.model ? ` ${r.model}` : ''}  #${r.finding} ${r.rating}${r.reason ? `:${r.reason}` : ''}  ${r.title}`);
      if (r.comment) console.log(`      note: ${r.comment.replace(/\r?\n/g, ' ')}`);
    }
  }
}
