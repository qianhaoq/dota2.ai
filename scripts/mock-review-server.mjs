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
import { LANE_MATCH } from './coach-lane-study.mjs';
import { attachMcp } from '@dota2ai/mcp';
import { LLMS_TXT } from '../lib/llmsTxt.js';
import { replayReview } from '../lib/agent/replayTool.js';
import { mapOpenDotaFetchError } from '../lib/matchReview/openDotaErrors.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticNotFound } from '../lib/staticNotFound.js';
import { DSH_PLUGIN_VERSION } from '../lib/dshRelease.js';
import { studyComplete } from './coach-study.mjs';
import { ROAR_MATCH } from './roar-study.mjs';
import { TIDE_MATCH } from './tide-study.mjs';
import { createReplayClips } from '../lib/replayClips.js';
import { createReplayFilms } from '../lib/replayFilms.js';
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
const study = process.env.COACH_STUDY === '1' || process.argv.includes('--coach-study');
const extraTraces = new Map();
if (study) {
  extraTraces.set(TIDE_MATCH,readFileSync(path.join(ROOT,'packages/review-engine/test/fixtures/trace-'+TIDE_MATCH+'.json.gz')));
  const fixture=file=>readFileSync(path.join(ROOT,'evals/coach',file));
  extraMatches.set(ROAR_MATCH,JSON.parse(fixture('match'+ROAR_MATCH+'.public.json').toString()));
  extraTraces.set(ROAR_MATCH,fixture('trace-'+ROAR_MATCH+'.json.gz'));
  extraMatches.set(LANE_MATCH,JSON.parse(fixture('match'+LANE_MATCH+'.public.json').toString()));
  extraTraces.set(LANE_MATCH,fixture('trace-'+LANE_MATCH+'.json.gz'));
}
const mockAgent = createMockAgent({
  syntheticIds: !study,
  extraTraces,
  root: ROOT,
  clips: createReplayClips(),
  films: createReplayFilms(),
  ...(study ? { completion: studyComplete } : {}),
  resolveClientIp: (req) => req.ip || 'local',
  extraMatches,
  mapError: mapOpenDotaFetchError,
});

app.use(mockAgent.router);
app.use(mockMidwayRouter(mockAgent.getMatchDetail, { study }));
app.use(createMockPatch({ resolveClientIp: (req) => req.ip || 'local' }).router);

attachMcp(app, {
  coachForRequest: (req, res) => mockAgent.router.forRequest(req, res),
  replayForRequest: (req, res) => { const api = mockAgent.router.forRequest(req, res); return { review: (args) => replayReview(api, args) }; },
});
app.get('/llms.txt', (_req, res) => res.type('text/plain').send(LLMS_TXT));

app.get('/api/dsh/version', (_req, res) => res.json({ version: DSH_PLUGIN_VERSION }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mock: true });
});

app.post('/api/events', (_req, res) => {
  res.status(202).json({ ok: true });
});

if (study) {
  // A cold link opens on the same verified material, including from a fresh browser.
  for (const lang of ['en','zh','ru','es']) {
    await mockAgent.service.start(String(ROAR_MATCH),'beastmaster',lang);
    await mockAgent.service.start(String(TIDE_MATCH),'tidehunter',lang);
    await mockAgent.service.start('9100904020', 'beastmaster', lang);
    await mockAgent.service.start('9100904020', 'sven', lang);
    await mockAgent.service.start(String(LANE_MATCH), 'night_stalker', lang);
    await mockAgent.service.start(String(LANE_MATCH), 'slark', lang);
    await mockAgent.service.start(String(LANE_MATCH), 'witch_doctor', lang);
  }
  const studyHead = `<meta name="dota2ai:showcase" content="9100904020:beastmaster ${ROAR_MATCH}:beastmaster ${TIDE_MATCH}:tidehunter ${LANE_MATCH}:night_stalker"><style>
    .cx-brand::after {content:'Scripted demo';font:600 11px/1.35 system-ui;color:inherit;opacity:.85}
    .cx-brand:lang(zh)::after {content:'预录讲解'}
    .cx-brand:lang(ru)::after {content:'Демо'}
    .cx-brand:lang(es)::after {content:'Demo guiada'}
    @media(max-width:750px){.cx-brand::after{content:'Demo';font-size:10px}}
  </style>`;
  app.get(['/', '/index.html','/r/:id','/pve','/p/:id'], (_req,res,next) => {
    try { res.type('html').send(readFileSync(path.join(DIST, 'index.html'),'utf8').replace('</head>',studyHead+'</head>')); }
    catch (err) { next(err); }
  });
}

app.use(express.static(DIST));
// A missing build file 404s instead of becoming index.html (lib/staticNotFound.js).
app.use(staticNotFound());

app.get('*', (req, res) => {
  res.sendFile(path.join(DIST, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`mock review server: http://localhost:${PORT} (local fixtures, no outbound requests)`);
});
