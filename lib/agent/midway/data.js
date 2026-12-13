import { lazyDataJson, lazyObject } from '../../data/jsonLoader.js';
import { createGuide } from './guide.js';

// Keep the event snapshots out of the DSH host bundle and cold start (ADR-005).
export const catalog = lazyDataJson('midway/catalog.json');
export const labels = lazyDataJson('midway/labels.json');
export const tactics = lazyDataJson('midway/tactics.json');
export const priorities = lazyDataJson('midway/priorities.json');
const plans = lazyDataJson('midway/plans.json');
const plays = lazyDataJson('midway/plays.json');
export const book = lazyObject(() => createGuide(catalog, plans, plays));
