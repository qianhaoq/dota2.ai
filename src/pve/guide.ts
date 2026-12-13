import { createGuide } from '../../lib/agent/midway/guide.js';
import catalog from '../../lib/data/midway/catalog.json';
import plans from '../../lib/data/midway/plans.json';
import plays from '../../lib/data/midway/plays.json';
import labels from '../../lib/data/midway/labels.json';
import tactics from '../../lib/data/midway/tactics.json';

export { CHECKED_ON, nameOf, roles, stages, timeOf } from '../../lib/agent/midway/guide.js';
export { catalog, plans, plays, labels, tactics };
export const { heroes, heroFor, choicesFor, rollFor, recipesFor, references, guideFor } = createGuide(catalog, plans, plays);
