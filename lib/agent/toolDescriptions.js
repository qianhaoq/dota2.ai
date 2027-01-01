/** Shared replay lookup documentation. The DSH host and packed CLI read the same
 * text as the web server from the packaged reference data (ADR-005). */
import { lazyDataJson } from '../data/jsonLoader.js';

export const replayToolDescriptions = lazyDataJson('reference/data/replay-tool-descriptions.json');
export const replayCopy = lazyDataJson('reference/data/replay-coach.json');
