import React, { createContext, useContext, useEffect, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

interface PanelHistoryState {
  stack: string[];
  index: number;
}

const PanelHistoryContext = createContext<boolean | null>(null);

/**
 * Tracks in-panel router history depth across route transitions (notably DSH's `MemoryRouter`,
 * which has no browser back button). Stays mounted at `AppRoutes` level while individual page
 * `<Shell>` instances mount and unmount.
 */
export const PanelHistoryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const navType = useNavigationType();
  const [history, setHistory] = useState<PanelHistoryState>(() => ({
    stack: [location.key],
    index: 0,
  }));

  useEffect(() => {
    const key = location.key;
    setHistory((prev) => {
      if (prev.stack[prev.index] === key) return prev;
      if (navType === 'PUSH') {
        const nextStack = [...prev.stack.slice(0, prev.index + 1), key];
        return { stack: nextStack, index: nextStack.length - 1 };
      }
      if (navType === 'REPLACE') {
        const nextStack = [...prev.stack];
        nextStack[prev.index] = key;
        return { stack: nextStack, index: prev.index };
      }
      // POP (back / forward): find matching entry in known stack, or step back by 1 if unknown.
      const found = prev.stack.lastIndexOf(key);
      if (found >= 0) return { stack: prev.stack, index: found };
      return { stack: prev.stack, index: Math.max(0, prev.index - 1) };
    });
  }, [location.key, navType]);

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
