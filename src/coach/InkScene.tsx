import React, { useState } from 'react';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { useTheme } from './themeStore';

type Subject = 'rift' | 'tavern' | 'magus' | 'tinkerer' | 'midway';

/** Decorative ink plates. Hero identity, scores and actions live in the document. */
export function InkScene({ subject, className = '', children }: React.PropsWithChildren<{
  subject: Subject;
  className?: string;
}>) {
  const base = useDota2AiRuntime().surface === 'dsh' ? shareOrigin() : '';
  const night = useTheme() === 'dark';
  const url = `${base}/brand/${subject}${night ? '-night' : ''}.webp`;
  const [broken, setBroken] = useState('');
  return (
    <div className={`ink-scene ink-${subject} ${className}`} aria-hidden="true">
      {url !== broken && (
        <img key={url} className="ink-plate" alt="" src={url} width={1120} height={400}
          decoding="async" onError={() => setBroken(url)} />
      )}
      {children}
    </div>
  );
}
