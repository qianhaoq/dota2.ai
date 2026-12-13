import React from 'react';
import { CARNIVAL_ART } from '../../lib/agent/midway/event.js';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';

/** The desktop panel runs on a local origin without the site's public files. */
export function MidwayArt() {
  const dsh = useDota2AiRuntime().surface === 'dsh';
  return <img src={(dsh ? shareOrigin() : '') + CARNIVAL_ART} alt="" decoding="async"
    onError={e => { e.currentTarget.hidden = true; }} />;
}
