import React, { useState } from 'react';
import { CARNIVAL_ART } from '../../lib/agent/midway/event.js';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { useTheme } from './themeStore';

/** The DSH panel runs on a local origin. Keep the original event art available
 * if the ink edition isn't deployed on the asset host yet. */
export function MidwayArt({ small = false }: { small?: boolean }) {
  const base = useDota2AiRuntime().surface === 'dsh' ? shareOrigin() : '';
  const night = useTheme() === 'dark';
  const art = `${base}/brand/midway${night ? '-night' : ''}${small ? '-small' : ''}.webp`;
  const fallback = base + CARNIVAL_ART;
  const [broken, setBroken] = useState('');
  return (
    <picture className="mw-event-art">
      {art !== broken && <source type="image/webp" srcSet={art} />}
      <img src={fallback} alt="" decoding="async" key={art}
        onError={e => {
          if (art !== broken && !e.currentTarget.currentSrc.endsWith(fallback)) setBroken(art);
          else e.currentTarget.hidden = true;
        }} />
    </picture>
  );
}
