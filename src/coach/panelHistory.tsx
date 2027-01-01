import React, { createContext, useContext, useLayoutEffect, useState } from 'react';
import { useLocation, useNavigationType, type Location } from 'react-router-dom';
import type { MatchConversation } from '../agent/ChatRail';
import type { ReplayBookmark } from '../studio/useReplay';

type Entry = Pick<Location, 'key'> & Partial<Pick<Location, 'pathname' | 'search' | 'hash'>> & {
  state?: { reviewTicket: number };
};
interface PanelHistoryState {
  stack: Entry[];
  index: number;
}

/** In-memory state for one DSH main slot. It never goes into the profile,
 * URL, or storage and holds no credentials, media or stream handles. */
export interface PanelVisit {
  history?: PanelHistoryState;
  starting?: { selection: string; settled: Promise<void> };
  match?: {
    key: string;
    guided: boolean;
    seat: string | null;
    lang: string;
    model: string | null;
    chat: MatchConversation;
    bookmark: ReplayBookmark;
  };
}
export const PanelVisitContext = createContext<PanelVisit | null>(null);
const PanelHistoryContext = createContext<boolean | null>(null);

function entryOf({ key, pathname, search, hash, state }: Location, panel: PanelVisit | null): Entry {
  if (!panel) return { key };
  // A switch can precede the lazy match page's first mount. Forward only
  // the opaque number. useReviewIntent alone can consume it, exactly once.
  const entry: Entry = { key, pathname, search, hash };
  if (Number.isSafeInteger(state?.reviewTicket)) entry.state = { reviewTicket: state.reviewTicket };
  return entry;
}

/** Mirror MemoryRouter navigation so the panel's Back button and restored
 * router agree, including after a replace, a back, or a forward branch. */
export const PanelHistoryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const navType = useNavigationType();
  const panel = useContext(PanelVisitContext);
  const [history, setHistory] = useState<PanelHistoryState>(() => panel?.history ?? {
    stack: [entryOf(location, panel)], index: 0,
  });

  useLayoutEffect(() => {
    const entry = entryOf(location, panel);
    if (history.stack[history.index].key !== entry.key) {
      if (navType === 'PUSH') {
        const stack = [...history.stack.slice(0, history.index + 1), entry];
        setHistory({ stack, index: stack.length - 1 });
      } else if (navType === 'REPLACE') {
        const stack = history.stack.slice();
        stack[history.index] = entry;
        setHistory({ stack, index: history.index });
      } else {
        const found = history.stack.findIndex(item => item.key === entry.key);
        const index = found >= 0 ? found : Math.max(0, history.index - 1);
        const stack = history.stack.slice();
        stack[index] = entry;
        setHistory({ stack, index });
      }
    } else if (panel) {
      panel.history = history;
      if (panel.match?.key !== entry.key) panel.match = undefined;
    }
  }, [location, navType, panel, history]);

  return (
    <PanelHistoryContext.Provider value={history.index > 0}>
      {children}
    </PanelHistoryContext.Provider>
  );
};

export function useCanGoBack(): boolean {
  const fromProvider = useContext(PanelHistoryContext);
  const location = useLocation();
  if (fromProvider !== null) return fromProvider;
  return location.key !== 'default';
}
