import { describe, expect, it, vi } from 'vitest';
import { lazyTransport } from '../src/transport.js';

describe('DSH transport for local replay sessions', () => {
  it('loads on the first network call, shares initialization and keeps instances separate', async () => {
    const create = vi.fn(options => options.baseFetch);
    const factory = vi.fn(() => ({ createProxyFetch: create }));
    vi.doMock('../src/proxyFetch.js', factory);
    try {
      const remote = { baseFetch: vi.fn(async url => url), proxy: 'http://localhost:18111' };
      const a = lazyTransport(remote);
      const b = lazyTransport({ baseFetch: async () => 'b' });
      expect(factory).not.toHaveBeenCalled();
      const init = { signal: new AbortController().signal, redirect: 'error' };
      expect(await Promise.all([a('one', init), a('two')])).toEqual(['one', 'two']);
      expect(create).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledWith(remote);
      expect(remote.baseFetch.mock.calls[0][1]).toBe(init);
      expect(await b('three')).toBe('b');
      expect(create).toHaveBeenCalledTimes(2);
    } finally {
      vi.doUnmock('../src/proxyFetch.js');
      vi.resetModules();
    }
  });

  it('never falls back to a direct request if the plugin transport cannot initialize', async () => {
    const baseFetch = vi.fn();
    vi.doMock('../src/proxyFetch.js', () => ({
      createProxyFetch() { throw new Error('missing transport'); },
    }));
    try {
      const send = lazyTransport({ baseFetch });
      await expect(send('https://unit.invalid/')).rejects.toThrow('missing transport');
      expect(baseFetch).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('../src/proxyFetch.js');
      vi.resetModules();
    }
  });

  it('clears a failed initialization so a later call can recover without direct fallback', async () => {
    const baseFetch = vi.fn(async (url) => `ok:${url}`);
    let attempts = 0;
    vi.doMock('../src/proxyFetch.js', () => ({
      createProxyFetch(options) {
        attempts += 1;
        if (attempts === 1) throw new Error('transient transport failure');
        return options.baseFetch;
      },
    }));
    try {
      const send = lazyTransport({ baseFetch });
      await expect(send('https://unit.invalid/first')).rejects.toThrow('transient transport failure');
      expect(baseFetch).not.toHaveBeenCalled();
      await expect(send('https://unit.invalid/second')).resolves.toBe('ok:https://unit.invalid/second');
      expect(attempts).toBe(2);
    } finally {
      vi.doUnmock('../src/proxyFetch.js');
      vi.resetModules();
    }
  });
});
