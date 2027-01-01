import React from 'react';

type IconProps = { size?: number; className?: string };

/** Small, decorative controls. Their button or link owns the accessible name. */
function glyph(drawing: React.ReactNode) {
  return function Icon({ size = 18, className }: IconProps) {
    return (
      <svg aria-hidden="true" focusable="false" className={className} width={size} height={size}
        viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round" strokeLinecap="round">
        {drawing}
      </svg>
    );
  };
}

const ring = <circle cx="12" cy="12" r="9.4" />;
export const Menu = glyph(<path d="M3 5.5h18M3 12h18M3 18.5h13" />);
export const X = glyph(<path d="M5 5l14 14M5 19 19 5" />);
export const ArrowRight = glyph(<path d="M3.5 12h17m-7-7 7 7-7 7" />);
export const ArrowUpRight = glyph(<path d="M5 19 19 5M7 5h12v12" />);
export const ChevronDown = glyph(<path d="m5 9 7 7 7-7" />);
export const ChevronRight = glyph(<path d="m9 5 7 7-7 7" />);
export const CodeXml = glyph(<path d="m6.5 7-5 5 5 5m11-10 5 5-5 5M14 3l-4 18" />);
export const Activity = glyph(<path d="M2 12h5l3-9 5 18 2.5-9H22" />);
export const Globe = glyph(<>{ring}<ellipse cx="12" cy="12" rx="4.4" ry="9.4" /><path d="M3 12h18" /></>);
export const Sun = glyph(<><circle cx="12" cy="12" r="5" /><path d="M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.6 1.6m12.8 12.8L20 20M4 20l1.6-1.6M18.4 5.6 20 4" /></>);
export const Moon = glyph(<path d="M21 14.5A9.3 9.3 0 0 1 9.5 3 8.7 8.7 0 0 0 21 14.5Z" />);
export const Sliders = glyph(<path d="M2 6h5m4 0h11M2 18h11m4 0h5M7 4v4h4V4zm6 12v4h4v-4Z" />);
export const Search = glyph(<><circle cx="10.5" cy="10.5" r="7.7" /><path d="m16 16 5 5" /></>);
export const User = glyph(<><circle cx="12" cy="7" r="4.3" /><path d="M4 21v-1.5a8 6 0 0 1 16 0V21" /></>);
export const Users = glyph(<><circle cx="9" cy="7" r="3.7" /><path d="M2 20v-1a7 5 0 0 1 14 0v1m0-16a3.6 3.6 0 0 1 0 7m2 3a5 5 0 0 1 4 5v1" /></>);
export const Swap = glyph(<path d="M3 7h17l-4-4m5 14H4l4 4" />);
export const Swords = glyph(<path d="M14 16 3 5V2.5h3L17 13m-4 5 5-5m-2.5 2.5L21 21m-3 0 3-3M14.5 7 19 2.5h2.5V5L17 9.5M7 13l4 4m-2-2-6 6m0-3 3 3" />);
export const CircleHelp = glyph(<>{ring}<path d="M9.2 9a2.85 2.85 0 0 1 5.7.2c0 2.4-2.9 2.4-2.9 4.7m0 3v.1" /></>);
export const CirclePlay = glyph(<>{ring}<path d="m10 8 6 4-6 4Z" /></>);
export const Clock = glyph(<>{ring}<path d="M12 6v6l4 2" /></>);
export const History = glyph(<path d="M3 3v6h6M3 9a9.3 9.3 0 1 1 .6 7M12 6v6l4 2" />);
export const Copy = glyph(<><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15 5V4a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1" /></>);
export const Check = glyph(<path d="m4 12 5 5L20 6" />);
export const ChevronLeft = glyph(<path d="m15 5-7 7 7 7" />);
