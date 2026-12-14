import { createGuide } from '../../lib/agent/midway/guide.js';
import catalog from '../../lib/data/midway/catalog.json';
import plans from '../../lib/data/midway/plans.json';
import plays from '../../lib/data/midway/plays.json';
import labels from '../../lib/data/midway/labels.json';
import tactics from '../../lib/data/midway/tactics.json';
import notes from '../../lib/data/midway/heroes.json';
import clears from '../../lib/data/midway/clears.json';
import exchange from '../../lib/data/midway/exchange.json';
import drills from '../../lib/data/midway/drills.json';

export { CHECKED_ON, finalStage, nameOf, roles, stages, timeOf } from '../../lib/agent/midway/guide.js';
export { catalog, plans, plays, labels, tactics, drills, exchange };
export type Move = keyof typeof drills;
export const moveKeys = Object.keys(drills) as Move[];
export const isMove = (key: string | null): key is Move => key !== null && Object.hasOwn(drills, key);
export const tierNames = [labels.easy, labels.medium, labels.hard];
export const { heroes, heroFor, choicesFor, rollFor, recipesFor, references, guideFor, clearsFor, drillFor } =
  createGuide(catalog, plans, plays, notes, clears, drills);
