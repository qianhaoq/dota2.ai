/**
 * Share of one hero's recorded direct damage to one boss. Unattributed
 * hits still contribute to the denominator. Don't combine them under a
 * made-up skill or compare them as if they had a stable identity.
 * @param {Array<{source: string|null, label?: string|null, amount: number}> | null | undefined} rows
 */
export function directDamageShares(rows) {
  if (!rows?.length || rows.some(row => !Number.isFinite(row?.amount) || row.amount < 0)) return null;
  const total = rows.reduce((sum, r) => sum + r.amount, 0);
  if (total <= 0) return null;
  const named = new Map();
  const groups = [];
  for (const row of rows) {
    const previous = row.source && named.get(row.source);
    if (previous) previous.amount += row.amount;
    else {
      const group = { ...row };
      groups.push(group);
      if (row.source) named.set(row.source, group);
    }
  }
  return groups.map(r => ({ ...r, share_of_direct_pct: +(100 * r.amount / total).toFixed(1) }));
}
