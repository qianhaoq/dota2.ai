import type { Playback } from './playback';

// One schematic for both views. Exact unit coordinates are separate.
export const INK_RIVER = 'M32 31 Q106 90 141 131 T222 234 Q267 258 300 300 T378 379 Q427 401 454 449 T581 578';
export const INK_LANES = 'M118 478 Q109 414 117 328 T116 183 Q116 115 180 125 H376 Q440 128 480 121 M118 478 L196 382 253 341 315 281 373 239 423 192 480 121 M118 478 H435 Q481 478 481 426 V121';

/** Reference Dota 2 tower world coordinates for subtle map-landmark bearings. */
export const MAP_LANDMARK_TOWERS: readonly { x: number; y: number; side: 'radiant' | 'dire' }[] = [
  { x: -6200, y: 1800, side: 'radiant' }, { x: -6200, y: -900, side: 'radiant' }, { x: -6500, y: -3400, side: 'radiant' },
  { x: -1600, y: -1400, side: 'radiant' }, { x: -3500, y: -2800, side: 'radiant' }, { x: -4600, y: -4100, side: 'radiant' },
  { x: 4900, y: -6100, side: 'radiant' }, { x: -500, y: -6100, side: 'radiant' }, { x: -3900, y: -6100, side: 'radiant' },
  { x: -4700, y: 6000, side: 'dire' }, { x: 0, y: 6000, side: 'dire' }, { x: 3500, y: 5800, side: 'dire' },
  { x: 500, y: 650, side: 'dire' }, { x: 2500, y: 2100, side: 'dire' }, { x: 4200, y: 3700, side: 'dire' },
  { x: 6200, y: -1700, side: 'dire' }, { x: 6200, y: 400, side: 'dire' }, { x: 6200, y: 3100, side: 'dire' },
];


// Index order within each corner is top / mid / bottom, outer to inner.
// These are bearings. Only a log event can cross out a tower.
export function towerBearings(board: Playback) {
  const falls = new Map(board.events.filter(e => e.kind === 'building')
    .map(e => [[e.side, e.lane, e.key].join('/'), e.t]));
  return MAP_LANDMARK_TOWERS.map((tower, index)=>{
    const lane=['top','mid','bot'][Math.floor(index % 9 / 3)];
    const side = !board.home ? null :
      (board.home === 'southwest') === (tower.side === 'radiant') ? 'ally' : 'enemy';
    const down = side ? falls.get([side,lane,'tower'+(index%3+1)].join('/')) : null;
    return { ...tower, side, lane, down: down ?? null };
  });
}
