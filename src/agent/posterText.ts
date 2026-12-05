/**
 * Text for the poster (#633): a verdict is set one sentence to a line, large. Pure.
 */

/** The most lines a verdict is set in; what is left over stays on the last one. */
export const VERDICT_MAX_LINES = 4;

/**
 * A verdict as lines, one sentence each. A sentence ends at 。！？!? or at a full stop followed by a space (so
 * "2.5k" and "30:26" stay whole); closing quotes and brackets stay with their sentence. Nothing is dropped or
 * reworded: joined back, the lines are the verdict.
 */
export function verdictLines(verdict: string | null | undefined, max: number = VERDICT_MAX_LINES): string[] {
  const text = typeof verdict === 'string' ? verdict.replace(/\s+/g, ' ').trim() : '';
  if (!text) return [];
  const parts = text
    .split(/(?<=[。！？!?][”’」』）)"'»]*)(?![”’」』）)"'»。！？!?.])\s*(?=\S)|(?<=\.[”’)"'»]*)\s+(?=\S)/u)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= max) return parts;
  const head = parts.slice(0, max - 1);
  const tail = parts.slice(max - 1);
  // Chinese sentences join with nothing between them, the others with a space.
  const joined = tail.reduce((acc, s) => (acc && /[。！？」』）”’]$/u.test(acc) ? `${acc}${s}` : acc ? `${acc} ${s}` : s), '');
  return [...head, joined];
}

/** `m:ss` of a second of the game; a second before the horn keeps its minus sign (`-0:30`). */
export const clockOf = (sec: number): string => `${sec < 0 ? '-' : ''}${Math.floor(Math.abs(sec) / 60)}:${String(Math.floor(Math.abs(sec)) % 60).padStart(2, '0')}`;
