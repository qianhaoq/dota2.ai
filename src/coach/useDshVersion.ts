import { useEffect, useState } from 'react';
import { newerDshVersion } from '../../lib/dshRelease.js';
import { runtimeFetch, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { DSH_PLUGIN_VERSION } from './accessSnippets';

// A published plugin can be newer than the current site build. Keep a usable
// command while loading, when offline, and inside DSH (no web API requests).
export function useDshVersion(enabled = true) {
  const { surface } = useDota2AiRuntime();
  const [version, setVersion] = useState(DSH_PLUGIN_VERSION);
  useEffect(() => {
    if (!enabled || surface !== 'web') return;
    const abort = new AbortController();
    void runtimeFetch('/api/dsh/version', { signal: abort.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (!abort.signal.aborted) setVersion(current => newerDshVersion(data?.version, current) ? data.version : current);
      })
      .catch(() => { /* retain the bundled pin */ });
    return () => abort.abort();
  }, [enabled, surface]);
  return version;
}
