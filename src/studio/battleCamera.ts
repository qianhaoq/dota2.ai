import { defaultCamera, eventAt, limit, matchesEvent, positionAt, type Playback, type Shot } from './playback';

// A camera is a reading aid. Its pivots may look back to the last position
// before a death. Unit markers and HP always use the current sample instead.
export const UNITS = 500;
export const FIELD_OF_VIEW = 39;
type Point = [number, number];
type View = { x: number; z: number; distance: number; yaw: number };

function lastPosition(b: Playback, i: number, at: number, seconds: number) {
  const p = positionAt(b, i, at);
  if (p) return p;
  for (let t = Math.floor(at); t >= b.from && t >= at - seconds; t--) {
    const prev = positionAt(b, i, t);
    if (prev) return prev;
  }
  return null;
}

function contain(points: Point[], shot: Shot, aspect: number, yaw=shot.camera.yaw): View {
  const {pitch} = shot.camera;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const [u,v] of points) {
    left = Math.min(left,u); right = Math.max(right,u);
    top = Math.min(top,v); bottom = Math.max(bottom,v);
  }
  const x = points.length ? (left+right)/(2*UNITS) : 0;
  const z = points.length ? -(top+bottom)/(2*UNITS) : 0;
  const slope = Math.tan(FIELD_OF_VIEW*Math.PI/360);
  let distance = 10.4;
  for (const [u,v] of points) {
    const dx = u/UNITS-x, dz = -v/UNITS-z;
    const across = dx*Math.cos(yaw) - dz*Math.sin(yaw);
    const back = dx*Math.sin(yaw) + dz*Math.cos(yaw);
    // Project both pivots into the actual viewport, including portrait mode.
    // Reserve space for labels, the header and the height of a miniature.
    distance = Math.max(distance, Math.cos(pitch)*back + Math.max(
      (Math.abs(across)+.76)/(.72*Math.max(.2,aspect)*slope),
      (Math.abs(back*Math.sin(pitch))+1.34)/(.64*slope),
    ));
  }
  return { x,z,distance:distance/shot.camera.zoom,yaw };
}

// Stage the pair side by side, including when the action runs north/south.
// The closest of the two opposing angles keeps north legible in the inset.
function pairAngle(points:Point[]) {
  if (points.length!==2) return 0;
  const [[x,y],[u,v]]=points;
  if (x===u && y===v) return 0;
  const angle=Math.atan2(v-y,u-x)-defaultCamera.yaw;
  return angle-Math.round(angle/Math.PI)*Math.PI;
}

/** Only deliberate seeks establish a shot. New casts in another lane do not
 * cut away in the middle of playback or when the user pauses or rotates. */
export function battleCamera(b: Playback, s: Shot, aspect: number) {
  const hero = lastPosition(b,s.focus,s.time,12);
  const fallback = () => contain(hero ? [hero] : b.heroes.flatMap((_,i)=>{
    const p=positionAt(b,i,s.time);
    return p ? [p] : [];
  }),s,aspect);
  const at = s.frameAt;
  if (s.inspect || at == null || (!s.range && Math.abs(s.time-at) >= 10)) return fallback();
  const event=eventAt(b,at,s.eventRef);
  // A clock only, an economic milestone or a missing citation is not a
  // request to track whoever happened to use an item seconds earlier.
  if (!event || event.t !== at || (s.eventRef && !matchesEvent(event,s.eventRef)) ||
      (!s.eventRef && (s.stop != null || event.target == null))) return fallback();
  const points: Point[] = [];
  for (const i of new Set([event.actor,event.target])) {
    if (i == null) continue;
    const p = event.kind === 'death' && i === event.target
      ? lastPosition(b,i,at,1.5) : positionAt(b,i,at);
    if (p) points.push(p);
  }
  if (!points.length) return fallback();
  const view = contain(points,s,aspect,s.camera.yaw+pairAngle(points));
  if (s.range || Math.abs(s.time-at) <= 4) return view;
  // Ease back to the selected hero after a manually opened play.
  const u = limit((Math.abs(s.time-at)-4)/6,0,1);
  const a = u*u*(3-2*u);
  const next = fallback();
  return {
    x:view.x+(next.x-view.x)*a, z:view.z+(next.z-view.z)*a,
    distance:view.distance+(next.distance-view.distance)*a, yaw:view.yaw+(next.yaw-view.yaw)*a,
  };
}
