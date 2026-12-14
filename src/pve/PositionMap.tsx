import React, { useId } from 'react';
import type { Move } from './guide';

type Point = [number, number];
const mint = '#78f1cd', red = '#ff8078', light = '#ffce76', blue = '#8db5ff';

function Wheel({ x, y, r = 10 }: { x: number; y: number; r?: number }) {
  return <g transform={`translate(${x} ${y}) scale(${r / 10})`} fill="#572637" stroke={red} strokeWidth="1.7">
    <circle r="10" /><circle r="3" />
    <path d="M0 -9V-3M0 3V9M-9 0H-3M3 0H9M-6 -6L-2 -2M2 2L6 6M6 -6L2 -2M-2 2L-6 6" />
  </g>;
}
function Row({ y, gap }: { y: number; gap: number }) {
  return <g>{[20, 52, 84, 116, 148, 180, 212, 244, 276].map(x =>
    Math.abs(x - gap) > 20 && <g key={x}>
      <path d={`M${x} ${y - 30}v22`} stroke={red} strokeWidth="2" opacity=".32" />
      <Wheel x={x} y={y} />
      <path d={`M${x - 4} ${y + 15}l4 4 4 -4`} fill="none" stroke={red} strokeWidth="1.6" />
    </g>)}</g>;
}
function Ally({ at: [x, y] }: { at: Point }) {
  return <path d={`M${x} ${y - 8}l8 8 -8 8 -8 -8Z`} fill={blue} stroke="#132641" strokeWidth="2" />;
}
function Box({ x, y, open }: { x: number; y: number; open?: boolean }) {
  return <g transform={`translate(${x} ${y})`} opacity={open ? .52 : 1}
    stroke={open ? blue : light} strokeWidth="2" fill="#46331c">
    <rect x="-13" y="-11" width="26" height="24" rx="3" />
    <rect x="-15" y="-14" width="30" height="6" rx="1" transform={open ? 'translate(-5 -7) rotate(-24)' : ''} />
    {!open && <path d="M0 -4V9M-6 2H6" strokeWidth="3" />}
  </g>;
}
function Unicycle({ x, y }: { x: number; y: number }) {
  return <g>
    <path d={`M0 ${y}H300`} stroke={red} opacity=".15" strokeWidth="34" />
    <path d={`M0 ${y}H300`} stroke={red} opacity=".7" strokeDasharray="6 7" />
    <Wheel x={x} y={y} r={16} />
    <path d={`M${x} ${y - 16}v-13m-10 0h20m12 23 7 6 -7 6`} fill="none" stroke={red} strokeWidth="3" />
  </g>;
}
function Scene({ move, step: i }: { move: Move; step: number }) {
  switch (move) {
    case 'spotlight': {
      const x = [123, 160, 206][i];
      return <>
        <circle cx={x} cy="94" r="74" fill={light} fillOpacity=".13" stroke={light} strokeWidth="1.6" />
        <circle cx={x} cy="94" r="45" fill={light} fillOpacity=".06" />
        <path d={`M${x + 29} 16h38m-7 -5 7 5 -7 5`} stroke={light} strokeWidth="2.4" fill="none" />
        <g transform={`translate(114 ${[6, 56, 159][i]})`} fill="none" stroke={red}>
          <path d="M10 12V112" strokeDasharray="4 4" strokeWidth="2" opacity=".72" />
          <path d="M0 -80V6a10 10 0 1 0 20 0V0l-5 5" strokeWidth="4" strokeLinejoin="round" />
        </g>
      </>;
    }
    case 'unicycle': {
      const x = [49, 180, 258][i];
      return <>
        <circle cx="201" cy="166" r="38" fill="#8c4554" fillOpacity=".3" stroke={red} strokeDasharray="4 4" />
        <Ally at={[129, 160]} />
        {Array.from({ length: 7 }, (_, j) => x - j * 36 > 15 && <circle key={j} cx={x - 36 - j * 36}
          cy="108" r="34" fill="#d16470" fillOpacity=".14" stroke={red} strokeDasharray="3 4" opacity=".85" />)}
        <Unicycle x={x} y={108} />
      </>;
    }
    case 'rescue': return <>
      <Box x={152} y={44} open={i === 2} />
      <Ally at={[245, 66]} />
      {i === 2 ? <Ally at={[184, 60]} /> :
        <path d="M240 65L166 46" stroke={blue} strokeWidth="2.5" strokeDasharray="6 3" />}
      {i === 0 && <Row y={99} gap={116} />}
      {i === 1 && <Row y={155} gap={116} />}
    </>;
    case 'thief': return <>
      <Box x={70} y={56} open />
      {i !== 2 && <path d="M86 53Q115 41 151 60" stroke={light} fill="none" strokeDasharray="3 4" strokeWidth="2" />}
      <Ally at={[237, 141]} />
      {[[99, 94], [168, 64], [223, 42]].map(([x, y], j) => j === 1 && i === 2 ? null :
        <g key={x} transform={`translate(${x} ${y})`} fill="#562434" stroke={red} strokeWidth="1.7">
          <path d="M-10 -4l-5 -12 10 5L0 -18l6 8 10 -6 -6 13Z" />
          <circle r="10" /><path d="M-5 -4l3 2m7 -2 -3 2M-5 3Q0 8 5 3" fill="none" />
        </g>)}
      {i === 1 && <path d="M231 135L179 75" stroke={blue} strokeWidth="2.5" strokeDasharray="6 3" />}
      <g transform="translate(19 125)" stroke={i === 2 ? mint : light} strokeWidth="2.4" fill="none">
        <rect y="10" width="21" height="18" rx="3" />
        <path d={i === 2 ? 'M5 10V3a6 6 0 0 1 12 0' : 'M5 10V6a6 6 0 0 1 12 0V10'} />
        <path d="M10 16v6" />
      </g>
    </>;
    case 'wheels': return <>
      {i !== 2 && <Row y={i === 0 ? 78 : 155} gap={212} />}
      <Row y={[8, 40, 164][i]} gap={116} />
    </>;
    case 'whip': return <>
      <g transform={`rotate(${[0, 23, -21][i]} 44 98)`} opacity={i === 2 ? .28 : 1}>
        <path d="M42 59L268 80V116L42 137Z" fill={red} fillOpacity=".18" stroke={red} strokeDasharray="6 4" />
        <path d="M44 98Q94 62 140 98T243 98L264 99" stroke={red} fill="none" strokeWidth="3" />
      </g>
      <circle cx="40" cy="98" r="11" fill={red} /><Ally at={[258, i ? 53 : 98]} />
    </>;
    case 'balls': return <>
      <g opacity={i === 2 ? .5 : 1}>
        <path d="M6 101H300M157 3L280 182" stroke={red} strokeWidth="2" strokeDasharray="5 5" />
        <circle cx="156" cy="101" r="21" fill={red} fillOpacity=".15" stroke={red} />
        <circle cx="212" cy="83" r="18" fill={red} fillOpacity=".12" stroke={red} />
        <circle cx={[73, 193, 285][i]} cy="101" r="13" fill={red} />
        <circle cx={[171, 203, 262][i]} cy={[24, 70, 155][i]} r="11" fill={red} />
      </g>
    </>;
    case 'daggers': return <>
      <Unicycle x={[79, 186, 267][i]} y={44} />
      {[36, 96, 156, 216, 276].map(x => <g key={x} transform={`translate(${x} ${[73, 114, 165][i]})`}>
        <path d="M0 -32V120" stroke={red} strokeDasharray="4 5" opacity=".6" />
        <path d="M-6 0L0 19 6 0H2V-8H-2V0Z" fill={red} />
      </g>)}
    </>;
  }
}

// Schematic examples. Points represent successive orders, not measured
// coordinates, projectile counts, collision bounds or safe pixels.
const positions: Record<Move, [Point, Point, Point, Point]> = {
  spotlight: [[68, 103], [151, 103], [195, 103], [242, 93]],
  unicycle: [[139, 105], [139, 65], [139, 35], [226, 40]],
  rescue: [[62, 137], [116, 132], [116, 132], [188, 103]],
  thief: [[132, 148], [132, 148], [132, 148], [132, 148]],
  wheels: [[155, 116], [212, 116], [116, 116], [116, 72]],
  whip: [[162, 101], [162, 152], [184, 93], [133, 112]],
  balls: [[155, 104], [127, 48], [106, 135], [162, 143]],
  daggers: [[96, 142], [126, 142], [126, 100], [169, 98]],
};

export function PositionMap({ move, step }: { move: Move; step: number }) {
  const id = useId();
  const [x, y] = positions[move][step];
  const aimed = (move === 'rescue' || move === 'thief') && step === 1;
  const inspecting = move === 'thief' && step !== 1;
  const [nx, ny] = inspecting ? [30, 141] : aimed ? (move === 'rescue' ? [152, 44] : [168, 64]) : positions[move][step + 1];
  const angle = Math.atan2(ny - y, nx - x) * 180 / Math.PI;
  return <svg className="mw-map" aria-hidden="true" viewBox="0 0 300 184">
    <defs>
      <pattern id={id} width="20" height="20" patternUnits="userSpaceOnUse">
        <path d="M0 20V0H20" fill="none" stroke="#273647" strokeWidth="1" />
      </pattern>
    </defs>
    <rect width="300" height="184" fill="#0b141e" />
    <rect width="300" height="184" fill={`url(#${id})`} opacity=".6" />
    <Scene move={move} step={step} />
    {!inspecting && <path d={`M${x} ${y}L${nx} ${ny}`} stroke={mint} strokeWidth="2.5" strokeDasharray={aimed ? '4 4' : undefined} />}
    <circle cx={x} cy={y} r="11" fill="#103833" stroke={mint} strokeWidth="2" />
    <path transform={`translate(${x} ${y}) rotate(${angle})`} d="M6 0L-5 5 -3 0 -5 -5Z" fill={mint} />
    <circle cx={nx} cy={ny} r={aimed || inspecting ? 21 : 9} fill="none" stroke={mint} strokeWidth="2" />
    {!aimed && !inspecting && <circle cx={nx} cy={ny} r="3" fill={mint} />}
  </svg>;
}
