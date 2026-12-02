#!/usr/bin/env node
/**
 * Deterministic, zero-LLM offline triage CLI over locally mirrored GCS bucket or AGENT_REVIEW_DIR.
 *
 * Compatible directory layouts:
 *   1) GCS bucket mirror:  <dir>/agent/*.{unverified,failed}.json, <dir>/agent/feedback/, <dir>/chat-logs/, <dir>/site-feedback/
 *   2) AGENT_REVIEW_DIR:   <dir>/*.{unverified,failed}.json, <dir>/feedback/, <dir>/chat-logs/, <dir>/site-feedback/
 *
 * Usage:
 *   node scripts/triage-report.mjs <dir> [--days 7] [--prompt-version 123] [--include-internal]
 *                                        [--list 20] [--markdown | --json] [--out triage.md] [--json-out triage.json]
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildTriageReport, formatTriageMarkdown, parseAgentArtifactName } from '../lib/triageReport.js';

const USAGE = 'Usage: node scripts/triage-report.mjs <dir> [--days <n>] [--prompt-version <n>] [--include-internal] [--list <n>] [--markdown] [--json] [--out <file>] [--json-out <file>]';

/**
 * Parse CLI arguments for `scripts/triage-report.mjs`. Returns `null` on invalid arguments.
 * @param {string[]} argv
 */
export function parseTriageArgs(argv) {
  const o = {
    dir: null,
    agentDir: null,
    feedbackDir: null,
    chatDir: null,
    siteFeedbackDir: null,
    days: 7,
    promptVersion: null,
    includeInternal: false,
    list: 20,
    markdown: false,
    json: false,
    out: null,
    jsonOut: null,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--include-internal') { o.includeInternal = true; continue; }
    if (a === '--markdown') { o.markdown = true; continue; }
    if (a === '--json') { o.json = true; continue; }
    if (['--days', '--prompt-version', '--list', '--out', '--json-out', '--agent-dir', '--feedback-dir', '--chat-dir', '--site-feedback-dir'].includes(a)) {
      const v = argv[i += 1];
      if (v == null || v.startsWith('--')) return null;
      if (a === '--days') {
        if (!/^\d+$/.test(v)) return null;
        o.days = Number(v);
      } else if (a === '--prompt-version') {
        if (!/^[1-9]\d*$/.test(v)) return null;
        o.promptVersion = Number(v);
      } else if (a === '--list') {
        if (!/^\d+$/.test(v)) return null;
        o.list = Number(v);
      } else if (a === '--out') o.out = v;
      else if (a === '--json-out') o.jsonOut = v;
      else if (a === '--agent-dir') o.agentDir = v;
      else if (a === '--feedback-dir') o.feedbackDir = v;
      else if (a === '--chat-dir') o.chatDir = v;
      else if (a === '--site-feedback-dir') o.siteFeedbackDir = v;
      continue;
    }
    if (a.startsWith('--')) return null;
    rest.push(a);
  }
  if (rest.length > 1) return null;
  if (rest.length === 1) o.dir = rest[0];
  if (!o.dir && !o.agentDir && !o.feedbackDir && !o.chatDir && !o.siteFeedbackDir) return null;
  return o;
}

async function isDirectory(path) {
  if (!path || !existsSync(path)) return false;
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}

async function readJsonRecordsFromDir(dir) {
  const records = [];
  let unreadable = 0;
  if (!(await isDirectory(dir))) return { records, unreadable };
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    try {
      records.push(JSON.parse(await readFile(join(dir, entry.name), 'utf8')));
    } catch {
      unreadable += 1;
    }
  }
  return { records, unreadable };
}

async function readAgentArtifactsFromDir(dir) {
  const unverified = [];
  const failed = [];
  let unreadableUnverified = 0;
  let unreadableFailed = 0;
  if (!(await isDirectory(dir))) return { unverified, failed, unreadableUnverified, unreadableFailed };
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    const meta = parseAgentArtifactName(entry.name);
    if (!meta || (meta.kind !== 'unverified' && meta.kind !== 'failed')) continue;
    const full = join(dir, entry.name);
    let mtimeMs = null;
    try { mtimeMs = (await stat(full)).mtimeMs; } catch { mtimeMs = null; }
    try {
      const data = JSON.parse(await readFile(full, 'utf8'));
      const item = { file: entry.name, meta, data, mtimeMs };
      if (meta.kind === 'unverified') unverified.push(item);
      else failed.push(item);
    } catch {
      if (meta.kind === 'unverified') unreadableUnverified += 1;
      else unreadableFailed += 1;
    }
  }
  return { unverified, failed, unreadableUnverified, unreadableFailed };
}

async function existingDirs(candidates) {
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    if (!c || seen.has(c)) continue;
    seen.add(c);
    if (await isDirectory(c)) out.push(c);
  }
  return out;
}

/**
 * Execute the offline triage CLI over a local GCS mirror or `AGENT_REVIEW_DIR`.
 * @param {string[]} argv
 * @param {{ stdout?: (s: string) => void, stderr?: (s: string) => void, now?: number }} [io]
 */
export async function runTriageCli(argv, io = {}) {
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  const o = parseTriageArgs(argv);
  if (!o) {
    stderr(`${USAGE}\n`);
    return { code: 2, report: null, markdown: null };
  }
  if (o.dir && !(await isDirectory(o.dir))) {
    stderr(`Cannot read directory: ${o.dir}\n`);
    return { code: 3, report: null, markdown: null };
  }

  const agentDirs = await existingDirs(
    o.agentDir ? [o.agentDir] : o.dir ? [join(o.dir, 'agent'), o.dir] : [],
  );
  const feedbackDirs = await existingDirs(
    o.feedbackDir ? [o.feedbackDir] : o.dir ? [join(o.dir, 'agent', 'feedback'), join(o.dir, 'feedback')] : [],
  );
  const chatDirs = await existingDirs(
    o.chatDir ? [o.chatDir] : o.dir ? [join(o.dir, 'chat-logs'), join(o.dir, 'agent', 'chat-logs')] : [],
  );
  const siteFeedbackDirs = await existingDirs(
    o.siteFeedbackDir ? [o.siteFeedbackDir] : o.dir ? [join(o.dir, 'site-feedback'), join(o.dir, 'agent', 'site-feedback')] : [],
  );

  const unverified = [];
  const failed = [];
  const feedback = [];
  const chatLogs = [];
  const siteFeedback = [];
  const unreadable = { unverified: 0, failed: 0, feedback: 0, chat_logs: 0, site_feedback: 0 };

  for (const d of agentDirs) {
    const res = await readAgentArtifactsFromDir(d);
    unverified.push(...res.unverified);
    failed.push(...res.failed);
    unreadable.unverified += res.unreadableUnverified;
    unreadable.failed += res.unreadableFailed;
  }
  for (const d of feedbackDirs) {
    const res = await readJsonRecordsFromDir(d);
    feedback.push(...res.records);
    unreadable.feedback += res.unreadable;
  }
  for (const d of chatDirs) {
    const res = await readJsonRecordsFromDir(d);
    chatLogs.push(...res.records);
    unreadable.chat_logs += res.unreadable;
  }
  for (const d of siteFeedbackDirs) {
    const res = await readJsonRecordsFromDir(d);
    siteFeedback.push(...res.records);
    unreadable.site_feedback += res.unreadable;
  }

  const report = buildTriageReport(
    { unverified, failed, feedback, chatLogs, siteFeedback, unreadable },
    { days: o.days, promptVersion: o.promptVersion, includeInternal: o.includeInternal, now: io.now },
  );
  const markdown = formatTriageMarkdown(report, { list: o.list });
  const jsonText = `${JSON.stringify(report, null, 2)}\n`;

  if (o.out) {
    await mkdir(dirname(o.out), { recursive: true });
    await writeFile(o.out, markdown, 'utf8');
  }
  if (o.jsonOut) {
    await mkdir(dirname(o.jsonOut), { recursive: true });
    await writeFile(o.jsonOut, jsonText, 'utf8');
  }

  if (o.json && !o.markdown) {
    stdout(jsonText);
  } else {
    stdout(markdown);
  }
  return { code: 0, report, markdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runTriageCli(process.argv.slice(2)).then((res) => { process.exitCode = res.code; });
}
