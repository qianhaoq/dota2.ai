import { describe, it, expect } from 'vitest';
import { DEFAULT_FLAGS, PREVIEW_FLAGS, parseFfOverride, previewOnly, resolveFlags } from './flags';
import { PREVIEW_STORE_KEY, rememberPreview } from './FlagsProvider';

const NO_ENV: Record<string, string | undefined> = {};

describe('resolveFlags — env parsing', () => {
  it('defaults: v2 UI owns / (cutover), legacy pieces stay available', () => {
    expect(resolveFlags({ env: NO_ENV, pathname: '/', search: '' })).toEqual(DEFAULT_FLAGS);
  });

  it('reads VITE_FF_<NAME> as 1/0/true/false', () => {
    const env = {
      VITE_FF_UI_V2: '1',
      VITE_FF_LEGACY_MENTOR: '0',
      VITE_FF_LEGACY_TABS: 'true',
      VITE_FF_LEGACY_NEXT_ACTIONS: 'false',
      VITE_FF_FAKEDOOR_V2: 'true',
    };
    expect(resolveFlags({ env, pathname: '/', search: '' })).toEqual({
      ui_v2: true,
      legacy_mentor: false,
      legacy_tabs: true,
      legacy_next_actions: false,
      fakedoor_v2: true,
      ui_poster: true,
    });
  });

  it('ignores invalid env values (defaults stay in effect)', () => {
    const flags = resolveFlags({ env: { VITE_FF_UI_V2: 'yes', VITE_FF_FAKEDOOR_V2: '2' }, pathname: '/', search: '' });
    expect(flags.ui_v2).toBe(true);
    expect(flags.fakedoor_v2).toBe(true);
  });

  it('fakedoor_v2 kill switch: VITE_FF_FAKEDOOR_V2=0 hides the card', () => {
    const flags = resolveFlags({ env: { VITE_FF_FAKEDOOR_V2: '0' }, pathname: '/m/9035042364', search: '' });
    expect(flags.fakedoor_v2).toBe(false);
    expect(flags.ui_v2).toBe(true);
  });

  it('rollback lever: VITE_FF_UI_V2=0 puts the legacy app back on /', () => {
    const flags = resolveFlags({ env: { VITE_FF_UI_V2: '0' }, pathname: '/', search: '' });
    expect(flags.ui_v2).toBe(false);
    // Route-forced surfaces are unaffected by the rollback env.
    expect(resolveFlags({ env: { VITE_FF_UI_V2: '0' }, pathname: '/m/9035042364', search: '' }).ui_v2).toBe(true);
    expect(resolveFlags({ env: { VITE_FF_UI_V2: '0' }, pathname: '/new', search: '' }).ui_v2).toBe(true);
  });
});

describe('resolveFlags — route forcing', () => {
  const env = { VITE_FF_UI_V2: '0', VITE_FF_LEGACY_MENTOR: '1' };

  it('/new and /m force ui_v2 on and legacy_* off', () => {
    for (const pathname of ['/new', '/new/preview', '/m/9035042364']) {
      const flags = resolveFlags({ env, pathname, search: '' });
      expect(flags.ui_v2, pathname).toBe(true);
      expect(flags.legacy_mentor, pathname).toBe(false);
      expect(flags.legacy_tabs, pathname).toBe(false);
      expect(flags.legacy_next_actions, pathname).toBe(false);
    }
  });

  it('/legacy forces ui_v2 off and legacy_* on', () => {
    for (const pathname of ['/legacy', '/legacy/tactical']) {
      const flags = resolveFlags({ env: { VITE_FF_UI_V2: '1', VITE_FF_LEGACY_TABS: '0' }, pathname, search: '' });
      expect(flags.ui_v2, pathname).toBe(false);
      expect(flags.legacy_mentor, pathname).toBe(true);
      expect(flags.legacy_tabs, pathname).toBe(true);
      expect(flags.legacy_next_actions, pathname).toBe(true);
    }
  });

  it('/ keeps env defaults (everything visible)', () => {
    const flags = resolveFlags({ env: NO_ENV, pathname: '/', search: '' });
    expect(flags.legacy_mentor && flags.legacy_tabs && flags.legacy_next_actions).toBe(true);
  });
});

describe('resolveFlags — ?ff= override', () => {
  it('parses name:1, other:0, bare name (on) and -name (off)', () => {
    expect(parseFfOverride('ui_v2:1,legacy_tabs:0,fakedoor_v2,-legacy_mentor')).toEqual({
      ui_v2: true,
      legacy_tabs: false,
      fakedoor_v2: true,
      legacy_mentor: false,
    });
    expect(parseFfOverride('bogus:1,ui_v2:maybe')).toEqual({});
    expect(parseFfOverride(null)).toEqual({});
  });

  it('applies when allowOverride is true', () => {
    const flags = resolveFlags({ env: NO_ENV, pathname: '/', search: '?ff=ui_v2:1,-legacy_tabs', allowOverride: true });
    expect(flags.ui_v2).toBe(true);
    expect(flags.legacy_tabs).toBe(false);
  });

  it('is ignored when not allowed', () => {
    const flags = resolveFlags({ env: NO_ENV, pathname: '/', search: '?ff=-ui_v2,-legacy_tabs', allowOverride: false });
    // ui_v2 stays on its default (cutover) value — the override is ignored.
    expect(flags.ui_v2).toBe(true);
    expect(flags.legacy_tabs).toBe(true);
  });

  it('is always allowed on /new and /m (v2 preview surfaces), still beating route forcing', () => {
    for (const pathname of ['/new', '/m/9035042364']) {
      const flags = resolveFlags({ env: NO_ENV, pathname, search: '?ff=legacy_mentor:1,ui_v2:0', allowOverride: false });
      expect(flags.legacy_mentor, pathname).toBe(true);
      expect(flags.ui_v2, pathname).toBe(false);
    }
  });

  it('preview kill switch: ?ff=-fakedoor_v2 hides the card on /new and /m', () => {
    for (const pathname of ['/new', '/m/9035042364']) {
      const flags = resolveFlags({ env: NO_ENV, pathname, search: '?ff=-fakedoor_v2', allowOverride: false });
      expect(flags.fakedoor_v2, pathname).toBe(false);
    }
  });

  it('is still ignored on /legacy without allowOverride', () => {
    const flags = resolveFlags({ env: NO_ENV, pathname: '/legacy', search: '?ff=ui_v2:1', allowOverride: false });
    expect(flags.ui_v2).toBe(false);
  });
});

describe('preview flags — a look anybody may switch by URL', () => {
  it('the poster look is on by default, everywhere', () => {
    expect(DEFAULT_FLAGS.ui_poster).toBe(true);
    expect(PREVIEW_FLAGS).toEqual(['ui_poster']);
    for (const pathname of ['/', '/r/9100904020', '/players/1', '/patch', '/new', '/m/1', '/legacy']) {
      expect(resolveFlags({ env: NO_ENV, pathname, search: '' }).ui_poster).toBe(true);
    }
  });

  it('?ff=-ui_poster switches it off on any page of a production build, and nothing else with it', () => {
    for (const pathname of ['/', '/r/9100904020', '/players/1', '/patch', '/legacy']) {
      const flags = resolveFlags({ env: NO_ENV, pathname, search: '?ff=-ui_poster,-fakedoor_v2,legacy_tabs:0&internal=1' });
      expect(flags.ui_poster).toBe(false);
      // The other names in the same URL stay what the build and the route made them.
      expect({ ...flags, ui_poster: true }).toEqual(resolveFlags({ env: NO_ENV, pathname, search: '' }));
    }
  });

  it('what the tab chose earlier holds on a URL that says nothing, and the URL has the last word', () => {
    const kept = { ui_poster: false };
    expect(resolveFlags({ env: NO_ENV, pathname: '/', search: '', preview: kept }).ui_poster).toBe(false);
    expect(resolveFlags({ env: NO_ENV, pathname: '/', search: '?ff=ui_poster', preview: kept }).ui_poster).toBe(true);
    expect(resolveFlags({ env: NO_ENV, pathname: '/', search: '?ff=ui_poster:1', preview: kept }).ui_poster).toBe(true);
    expect(resolveFlags({ env: NO_ENV, pathname: '/', search: '?ff=ui_poster:0' }).ui_poster).toBe(false);
    // Only preview flags are taken from what was kept: a stored value cannot switch anything else.
    const forged = { ui_poster: false, ui_v2: false, fakedoor_v2: false } as any;
    expect(resolveFlags({ env: NO_ENV, pathname: '/', search: '', preview: forged })).toEqual({ ...DEFAULT_FLAGS, ui_poster: false });
    expect(previewOnly(forged)).toEqual({ ui_poster: false });
    expect(previewOnly({ ui_poster: 'yes' } as any)).toEqual({});
    expect(previewOnly(null)).toEqual({});
  });

  it('the build can turn it off (rollback lever), and a visitor can still switch it back on', () => {
    const env = { VITE_FF_UI_POSTER: '0' };
    expect(resolveFlags({ env, pathname: '/', search: '' }).ui_poster).toBe(false);
    expect(resolveFlags({ env, pathname: '/', search: '?ff=ui_poster' }).ui_poster).toBe(true);
  });

  it('a tab remembers the choice across links that drop the query', () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
    expect(rememberPreview('', store)).toEqual({});
    expect(data.size).toBe(0);
    expect(rememberPreview('?ff=ui_poster&internal=1', store)).toEqual({ ui_poster: true });
    expect(JSON.parse(data.get(PREVIEW_STORE_KEY)!)).toEqual({ ui_poster: true });
    expect(rememberPreview('', store)).toEqual({ ui_poster: true });
    expect(rememberPreview('?lang=zh', store)).toEqual({ ui_poster: true });
    // Switched off by URL: remembered as off, so a build that defaults to it can be left too.
    expect(rememberPreview('?ff=-ui_poster', store)).toEqual({ ui_poster: false });
    expect(rememberPreview('', store)).toEqual({ ui_poster: false });
    // Other flags in the URL are not kept.
    expect(rememberPreview('?ff=-fakedoor_v2', store)).toEqual({ ui_poster: false });
    expect(JSON.parse(data.get(PREVIEW_STORE_KEY)!)).toEqual({ ui_poster: false });
  });

  it('a store that is missing, refuses or holds rubbish does not break the page: the URL alone counts', () => {
    expect(rememberPreview('?ff=ui_poster', null)).toEqual({ ui_poster: true });
    expect(rememberPreview('', null)).toEqual({});
    const refusing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(rememberPreview('?ff=ui_poster', refusing)).toEqual({ ui_poster: true });
    expect(rememberPreview('', refusing)).toEqual({});
    for (const junk of ['not json', '[1]', '"x"', 'null', '{"ui_poster":"yes","ui_v2":false}']) {
      expect(rememberPreview('', { getItem: () => junk, setItem: () => {} })).toEqual({});
    }
  });
});
