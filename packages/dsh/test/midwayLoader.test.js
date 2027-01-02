import { describe, expect, it, vi } from 'vitest';
import { lazyMidway } from '../src/midwayLoader.js';

describe('DSH Midway PvE lazy loader', () => {
  it('loads on first PvE call, shares concurrent initialization, and isolates instances', async () => {
    const create = vi.fn((options) => ({ tag: options.tag }));
    const factory = vi.fn(() => ({ createDshMidway: create }));
    vi.doMock('../src/midway.js', factory);
    try {
      const getOptsA = vi.fn(() => ({ tag: 'instance-a' }));
      const loadA = lazyMidway(getOptsA);
      const loadB = lazyMidway({ tag: 'instance-b' });
      expect(factory).not.toHaveBeenCalled();
      expect(getOptsA).not.toHaveBeenCalled();
      const [a1, a2] = await Promise.all([loadA(), loadA()]);
      expect(a1).toBe(a2);
      expect(a1).toEqual({ tag: 'instance-a' });
      expect(getOptsA).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(1);
      const b1 = await loadB();
      expect(b1).toEqual({ tag: 'instance-b' });
      expect(b1).not.toBe(a1);
      expect(create).toHaveBeenCalledTimes(2);
    } finally {
      vi.doUnmock('../src/midway.js');
      vi.resetModules();
    }
  });

  it('recovers after an initialization failure instead of caching a rejected promise', async () => {
    let attempts = 0;
    vi.doMock('../src/midway.js', () => ({
      createDshMidway(options) {
        attempts += 1;
        if (attempts === 1) throw new Error('midway init failed');
        return { ok: true, tag: options.tag };
      },
    }));
    try {
      const load = lazyMidway({ tag: 'retry-ok' });
      await expect(load()).rejects.toThrow('midway init failed');
      await expect(load()).resolves.toEqual({ ok: true, tag: 'retry-ok' });
      expect(attempts).toBe(2);
    } finally {
      vi.doUnmock('../src/midway.js');
      vi.resetModules();
    }
  });
});
