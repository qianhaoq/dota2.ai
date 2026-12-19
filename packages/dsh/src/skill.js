import { readFileSync } from 'node:fs';

const SKILL_MD_URL = new URL('../skills/dota2ai/SKILL.md', import.meta.url);

/** Parse simple YAML frontmatter key/value pairs from SKILL.md so metadata has one single source of truth. */
export function parseSkillFrontmatter(markdown) {
  const m = String(markdown ?? '').match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

const RAW_SKILL_MD = readFileSync(SKILL_MD_URL, 'utf8');
const FRONTMATTER = parseSkillFrontmatter(RAW_SKILL_MD);

/** The skill the plugin registers on a host with a skill registry (`ctx.skills`). */
export const SKILL = {
  name: FRONTMATTER.name || 'dota2ai',
  description: FRONTMATTER.description || 'Review a player\'s own public Dota 2 games with dota2.ai inside DSH.',
  whenToUse: 'Someone asks to review a Dota 2 match, why they lost, inspect multi-game player trends, ask about the current patch or meta, ask for Midway of Madness (迷乱奇境) PvE advice or PvE replay review, how their last game went, how one hero plays against another, or how Dota 2 mechanics, dispels, BKB/debuff immunity, Break, illusions, or hero/item interactions work.',
  source: 'runtime',
};

/** SKILL.md without its frontmatter: name and description are registered as fields. */
export function skillBody(markdown) {
  return markdown.replace(/^---\n[\s\S]*?\n---\n+/, '');
}

/** The registration, read from skills/dota2ai/SKILL.md (a sibling of src/ and of the bundled lib/). */
export function skillRegistration() {
  const raw = readFileSync(SKILL_MD_URL, 'utf8');
  const fm = parseSkillFrontmatter(raw);
  return {
    ...SKILL,
    ...(fm.name ? { name: fm.name } : {}),
    ...(fm.description ? { description: fm.description } : {}),
    content: skillBody(raw),
  };
}

/** Requests from our own checks are marked so the site's funnel does not count them. */
export function headersFor(env) {
  return env.DOTA2AI_INTERNAL === '1' ? { 'X-Dota2ai-Internal': '1' } : {};
}
