/** Shared replay lookup documentation. The DSH host and packed CLI read the same
 * text as the web server from the packaged reference data (ADR-005). */
import { loadDataJson } from '../data/jsonLoader.js';

export const replayToolDescriptions = loadDataJson('reference/data/replay-tool-descriptions.json');
