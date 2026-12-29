// A death and an item press can be recorded in the same tenth. If one
// of the original row numbers is missing, their order is not established.
export function logOrder(events) {
  const row = e => Number.isSafeInteger(e.row) && e.row >= 0 ? e.row : Infinity;
  events.sort((a,b) => a.t - b.t || row(a) - row(b));
  const unknown = new Set();
  for (let i = 1; i < events.length; i++) {
    const a = events[i-1], b = events[i];
    if (a.t === b.t && (row(b) === Infinity || row(a) === row(b))) unknown.add(b.t);
  }
  return { events, unknown };
}
