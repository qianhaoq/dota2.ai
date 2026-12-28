/**
 * Named combat-log impacts shared by the event rail and the replay tools.
 * They mark application, never duration. Sampled control flags have a
 * separate clock. Crippling Fear silences, unlike Willow's fear.
 * @param {string | null | undefined} key
 * @returns {'taunted'|'silenced'|'feared'|'stunned'|'bash'|'debuff_immune'|null}
 */
export function modifierImpact(key) {
  switch (key) {
    case 'modifier_axe_berserkers_call': return 'taunted';
    case 'modifier_night_stalker_crippling_fear': return 'silenced';
    case 'modifier_dark_willow_debuff_fear': return 'feared';
    case 'modifier_stunned': return 'stunned';
    case 'modifier_bashed': return 'bash';
    case 'modifier_black_king_bar_immune': return 'debuff_immune';
    default: return null;
  }
}
