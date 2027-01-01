/**
 * Did the tools give the review model the facts a game turns on? (#537 follow-up) Checked on the replay with the
 * review's own toolkit, without a model: free and in seconds, so a tool change is checked before a paid eval.
 *
 * A rubric's `facts_exposed` lists, per tool call, paths that must hold a value (`has`) and paths that must not
 * (`lacks`). A path is dot-separated keys; `[key=value]` picks the element of a list whose key is that value:
 *   "build.answers_to_top_killers[killer=ursa].stop_it_items.items[item=cyclone].lasts_seconds"
 * `null` counts as absent for `has` (unknown is not a fact given) and as present for `lacks` (the field is there).
 */

const SEG = /^([^[\]]+)?(?:\[([^=\]]+)=([^\]]+)\])?$/;

/** The value at a path, or undefined when any step is missing. */
export function atPath(obj, path) {
  let cur = obj;
  for (const part of String(path).split('.')) {
    const m = part.match(SEG);
    if (!m) return undefined;
    const [, key, k, v] = m;
    if (key) cur = cur && typeof cur === 'object' ? cur[key] : undefined;
    if (k) cur = Array.isArray(cur) ? cur.find((x) => x && typeof x === 'object' && String(x[k]) === v) : undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}

/**
 * Check one rubric's facts_exposed against a toolkit.
 * @param {{ facts_exposed?: { tool: string, args?: object, has?: string[], lacks?: string[] }[] }} rubric
 * @param {{ runTool: (name: string, args: object) => any }} kit
 * @returns {Promise<{ checked: number, failed: { tool: string, path: string, want: 'has' | 'lacks' }[] }>}
 */
export async function checkFactsExposed(rubric, kit) {
  const failed = [];
  let checked = 0;
  for (const c of rubric?.facts_exposed ?? []) {
    if (!c?.tool || !Array.isArray(c.has ?? []) || !Array.isArray(c.lacks ?? [])) {
      throw new Error('invalid facts_exposed call');
    }
    const paths = [...(c.has ?? []), ...(c.lacks ?? [])];
    if (!paths.length || paths.some(p => typeof p !== 'string' || !p.split('.').every(seg => seg && SEG.test(seg)))) {
      throw new Error(`${c.tool}: empty or invalid fact paths`);
    }
    let out;
    try {
      out = c.tool === 'match_brief'
        ? (typeof kit.matchBrief === 'function' ? kit.matchBrief() : kit.matchBrief)
        : await kit.runTool(c.tool, c.args ?? {});
    } catch (cause) {
      throw new Error(`${c.tool}: lookup threw`, { cause });
    }
    // An unavailable lookup cannot prove that a field is absent.
    if (out == null || out.error != null) throw new Error(`${c.tool}: no usable tool result`);
    for (const path of c.has ?? []) {
      checked += 1;
      const v = atPath(out, path);
      if (v === undefined || v === null || (Array.isArray(v) && !v.length)) failed.push({ tool: c.tool, path, want: 'has' });
    }
    for (const path of c.lacks ?? []) {
      checked += 1;
      if (atPath(out, path) !== undefined) failed.push({ tool: c.tool, path, want: 'lacks' });
    }
  }
  return { checked, failed };
}
