/**
 * Local fixture preview server (QA / screenshots — zero outbound requests).
 *
 *   npm run build && npm run preview:mock        # http://localhost:4180
 *
 * Serves ./dist and the real /api/agent/*, /api/patch/* and /api/pve/* routers over local fixtures.
 * No outbound fetches or real LLM calls.
 *
 * The review agent (/r/9100904020, /api/agent/*) runs the real router,
 * service, tools and verifier with a scripted model and a fake replay
 * pipeline: scripts/mock-agent.mjs.
 */

import express from 'express';
import { attachMcp } from '@dota2ai/mcp';
import { LLMS_TXT } from '../lib/llmsTxt.js';
import { replayReview } from '../lib/agent/replayTool.js';
import { mapOpenDotaFetchError } from '../lib/matchReview/openDotaErrors.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticNotFound } from '../lib/staticNotFound.js';
import { createMockAgent } from './mock-agent.mjs';
import { createMockPatch } from './mock-patch.mjs';
import { equipmentRun, exampleRun, mockMidwayRouter } from './mock-midway.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const PORT = Number(process.env.PORT || 4180);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

const extraMatches = new Map([
  [exampleRun.match_id, exampleRun],
  [equipmentRun.match_id, equipmentRun],
  [9091400302, JSON.parse(readFileSync(path.join(ROOT, 'src/fixtures/coach/match9091400302.parsed.json'), 'utf8'))],
]);
const mockAgent = createMockAgent({
  root: ROOT,
  resolveClientIp: (req) => req.ip || 'local',
  extraMatches,
  mapError: mapOpenDotaFetchError,
});

app.use(mockAgent.router);
app.use(mockMidwayRouter(mockAgent.getMatchDetail));
app.use(createMockPatch({ resolveClientIp: (req) => req.ip || 'local' }).router);

attachMcp(app, {
  coachForRequest: (req, res) => mockAgent.router.forRequest(req, res),
  replayForRequest: (req, res) => { const api = mockAgent.router.forRequest(req, res); return { review: (args) => replayReview(api, args) }; },
});
app.get('/llms.txt', (_req, res) => res.type('text/plain').send(LLMS_TXT));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mock: true });
});

app.post('/api/events', (_req, res) => {
  res.status(202).json({ ok: true });
});

app.use(express.static(DIST));
// A missing build file 404s instead of becoming index.html (lib/staticNotFound.js).
app.use(staticNotFound());

app.get('*', (req, res) => {
  res.sendFile(path.join(DIST, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`mock review server: http://localhost:${PORT} (local fixtures, no outbound requests)`);
});
