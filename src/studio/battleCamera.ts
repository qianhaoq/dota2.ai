import { defaultCamera, eventAt, limit, matchesEvent, positionAt, type Playback, type Shot } from './playback';
import { followUp } from './sceneFacts';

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
  const measured=s.measureRef && followUp(b,s);
  if(measured && measured.active) {
    const {points,actor,anchor,ally}=measured;
    const pivots=[points[anchor]!,points[ally]!,points[actor]!];
    return contain(pivots,{...s,camera:{...s.camera,zoom:1}},aspect,
      s.camera.yaw+pairAngle(pivots.slice(0,2)));
  }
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
  // Three paced beats. Fade to the logged pair, then include the nearest
  // support on each side. Fix the axis once so scrubbing is deterministic.
  // A manual orbit always overrides this director.
  if (s.directed && s.range && s.camera===defaultCamera && s.mode==='depth') {
    const delta=s.time-at;
    const u=limit((Math.abs(delta)-.45)/2.55,0,1), mix=u*u*(3-2*u);
    if (!mix) return view;
    const keyTime=limit(at+(delta<0?-3:3),s.range.from,s.range.to);
    const wide=points.slice();
    const players=b.heroes.flatMap((h,i)=>{
      const p=positionAt(b,i,keyTime);
      if(!p)return [];
      const dist=Math.min(...points.map(([x,y])=>Math.hypot(p[0]-x,p[1]-y)));
      return dist<=2600?[{p,dist,i,foe:h.side==='enemy'}]:[];
    }).sort((a,b)=>a.dist-b.dist);
    for (const foe of [false,true]) {
      const side=players.filter(p=>p.foe===foe);
      for (const {p} of side.filter(v=>v.i===event.actor || v.i===event.target || v.i===s.focus)) wide.push(p);
      for (const {p} of side.slice(0,delta<0?2:3)) wide.push(p);
    }
    const context=contain(wide,s,aspect,view.yaw);
    return {x:view.x+(context.x-view.x)*mix,z:view.z+(context.z-view.z)*mix,yaw:view.yaw,
      distance:view.distance+(Math.max(view.distance*1.18,context.distance)-view.distance)*mix};
  }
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
