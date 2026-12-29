import React from 'react';
import { T, type EvidenceRenderCtx } from './shared';

type Sample = { clock: string; distance: Record<string, number | null> };
type Column = { label: string; sample?: Sample | null };
type Props = Pick<EvidenceRenderCtx, 't' | 'N' | 'clockLink'> & {
  actor?: string; columns: Column[];
};

/** A whole-second position sample has its own clock. It is neither the
 * precise destruction time nor a distance to the middle of the fight. */
export function Distances({ actor, columns, t, N, clockLink }: Props) {
  const shown = columns.filter((c): c is Column & { sample: Sample } =>
    !!c.sample?.clock && Object.values(c.sample.distance ?? {}).some(Number.isFinite));
  const heroes = [...new Set(shown.flatMap(({ sample }) =>
    Object.keys(sample.distance).filter(h => Number.isFinite(sample.distance[h]))))];
  if (!actor || !heroes.length) return null;
  const distance = (hero: string) => shown[0].sample.distance[hero] ?? Infinity;
  heroes.sort((a, b) => distance(a) - distance(b));
  return <div className="ag-follow">
    <table>
      <thead><tr>
        <th scope="col">{t(T.fromHero).replace('{hero}', N(actor))}</th>
        {shown.map(({ label, sample }) => <th scope="col" key={label}>
          {label}<br/>{clockLink ? clockLink(sample.clock, { sample:true }) : sample.clock}
        </th>)}
      </tr></thead>
      <tbody>{heroes.map(hero => <tr key={hero}>
        <th scope="row">{N(hero)}</th>
        {shown.map(({ label, sample }) => <td key={label}>{sample.distance[hero] ?? '—'}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}
