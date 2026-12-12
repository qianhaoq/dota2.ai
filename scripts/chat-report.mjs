#!/usr/bin/env node
/**
 * Summarize what readers asked the coach and patch advisor (lib/chatLog.js).
 *
 * From GCS:
 *   gcloud storage cp -r gs://<bucket>/chat-logs ./chat-logs
 *   node scripts/chat-report.mjs ./chat-logs [--list 40] [--include-internal] [--json out.json]
 *
 * Or directly from Cloud Logging:
 *   gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="dota2-ai" AND jsonPayload.type="chat_log"' \
 *     --project <project> --freshness=7d --limit=2000 --format=json | node scripts/chat-report.mjs [--list 40]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseChatLogText, summarizeChatLogs } from '../lib/chatLog.js';

const args = process.argv.slice(2);
const valueFlags = new Set(['--list', '--json']);
const opts = {};
let includeInternal = false;
let dir = null;

for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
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

const list = opts['--list'] != null && Number.isInteger(Number(opts['--list'])) && Number(opts['--list']) >= 0
  ? Number(opts['--list'])
  : 30;

const records = [];
let unreadable = 0;

if (dir) {
  let files;
  try { files = readdirSync(dir).filter((f) => !f.startsWith('.')); } catch {
    console.error(`cannot read ${dir}`);
    process.exit(3);
  }
  for (const f of files) {
    try { records.push(JSON.parse(readFileSync(join(dir, f), 'utf8'))); } catch { unreadable += 1; }
  }
} else {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  records.push(...parseChatLogText(Buffer.concat(chunks).toString('utf8')));
}

const s = summarizeChatLogs(records, { includeInternal });
if (opts['--json']) writeFileSync(opts['--json'], `${JSON.stringify(s, null, 2)}\n`);

const fmtMap = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}=${n}`).join(' ') || 'none';
console.log(`chat questions: ${s.total} (excluded internal=${s.internal_excluded}, skipped=${s.skipped}, unreadable=${unreadable})`);
console.log(`  surface: ${fmtMap(s.by_surface)}`);
console.log(`  lang:    ${fmtMap(s.by_lang)}`);
console.log(`  status:  ${fmtMap(s.by_status)}`);
const unverifiedKindsText = Object.keys(s.unverified_by_kind).length ? ` (${fmtMap(s.unverified_by_kind)})` : '';
console.log(`  unverified: ${s.unverified_turns}${unverifiedKindsText}`);
console.log(`  repairs: ${s.repair_known_turns > 0 ? `${s.repaired_turns}/${s.repair_known_turns} (${Math.round((s.repair_rate ?? 0) * 100)}%)` : 'unknown'}`);
console.log(`  tool errors: ${s.tool_errors == null ? 'unknown' : fmtMap(s.tool_errors)}`);
if (s.top_tools.length) {
  console.log(`  top tools: ${s.top_tools.slice(0, 10).map((t) => `${t.tool}(${t.count})`).join(', ')}`);
}
if (s.top_matches.length) {
  console.log(`  top matches: ${s.top_matches.slice(0, 8).map((m) => `${m.match_id}${m.hero ? `/${m.hero}` : ''}(${m.count})`).join(', ')}`);
}
if (s.issues.length > 0) {
  const issueLimit = list > 0 ? Math.min(list, s.issues.length) : s.issues.length;
  console.log(`\nIssues (${issueLimit} of ${s.issues.length}):`);
  for (const r of s.issues.slice(0, issueLimit)) {
    const where = r.surface === 'patch_chat'
      ? 'patch'
      : `${r.surface === 'mcp_grok_ask' ? 'grok:' : r.surface === 'mcp_ask' ? 'mcp:' : ''}${r.match_id ?? '?'} ${r.hero ?? '?'}`;
    const unv = r.unverified_count > 0
      ? ` unverified=${r.unverified_count}${r.unverified_kinds.length ? `(${r.unverified_kinds.join(',')})` : ''}`
      : '';
    const rep = r.repair_rounds != null && r.repair_rounds > 0 ? ` repairs=${r.repair_rounds}` : '';
    console.log(`  ${String(r.at ?? '').slice(0, 16)}  ${where} (${r.lang} #${r.turn} ${r.status}${unv}${rep})`);
    console.log(`    Q: ${r.question.replace(/\r?\n/g, ' ')}`);
  }
}
if (list > 0 && s.recent.length) {
  console.log(`\nNewest questions (${Math.min(list, s.recent.length)} of ${s.recent.length}):`);
  for (const r of s.recent.slice(0, list)) {
    const where = r.surface === 'patch_chat'
      ? 'patch'
      : `${r.surface === 'mcp_grok_ask' ? 'grok:' : r.surface === 'mcp_ask' ? 'mcp:' : ''}${r.match_id ?? '?'} ${r.hero ?? '?'}`;
    const tools = r.tools.length ? ` [${r.tools.join(',')}]` : '';
    const refs = r.refs.length ? ` (refs: ${r.refs.join(', ')})` : '';
    console.log(`  ${String(r.at ?? '').slice(0, 16)}  ${where} (${r.lang} #${r.turn} ${r.status})${tools}`);
    console.log(`    Q: ${r.question.replace(/\r?\n/g, ' ')}${refs}`);
  }
}
