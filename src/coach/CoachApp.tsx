/**
 * Backward-compatible re-export barrel for legacy callers & tests.
 * Route entry points (`src/App.tsx`, `AgentMatchPage.tsx`) import directly from
 * `./Shell`, `./CoachHome`, `./PlayerHub`, `../patch/PatchPage`, and `../developers/DevelopersPage`
 * so Vite code-splits every route cleanly without pulling secondary routes into the landing bundle.
 */
export { Shell, SafeImg, AREA, shareLinks } from './Shell';
export { AgentSnippets } from './AgentSnippets';
export { CoachHome } from './CoachHome';
export { CoachPlayerPage, PlayerHub } from './PlayerHub';
export { PATCH_NEWS_RETRIES, PatchNews, PatchPage } from '../patch/PatchPage';
export { DevelopersPage } from '../developers/DevelopersPage';
