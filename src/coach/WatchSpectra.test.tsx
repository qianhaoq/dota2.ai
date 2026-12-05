// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Lang } from './ui';

let activeLang: Lang = 'en';
vi.mock('../v2/i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: activeLang, setLang: () => {} }),
}));

const {
  WATCH_SPECTRA_DEMO_MATCH_ID,
  WATCH_SPECTRA_HOME_URL,
  WatchSpectraHomeCard,
  WatchSpectraMatchLink,
  watchSpectraMatchUrl,
} = await import('./WatchSpectra');

afterEach(() => {
  cleanup();
  activeLang = 'en';
});

describe('watchSpectraMatchUrl', () => {
  it('builds a canonical hash replay URL for valid match IDs', () => {
    expect(watchSpectraMatchUrl('9108581318')).toBe('https://watchspectra.com/#/match/9108581318');
    expect(watchSpectraMatchUrl(9091400302)).toBe('https://watchspectra.com/#/match/9091400302');
    expect(watchSpectraMatchUrl('#9100904020')).toBe('https://watchspectra.com/#/match/9100904020');
  });

  it('returns null for invalid or unsafe match IDs', () => {
    expect(watchSpectraMatchUrl('')).toBeNull();
    expect(watchSpectraMatchUrl('0')).toBeNull();
    expect(watchSpectraMatchUrl('javascript:alert(1)')).toBeNull();
    expect(watchSpectraMatchUrl('../evil')).toBeNull();
    expect(watchSpectraMatchUrl(null)).toBeNull();
  });
});

describe('WatchSpectraHomeCard', () => {
  it.each<Lang>(['en', 'zh', 'ru', 'es'])('renders multilingual (%s) links to WatchSpectra home and demo replay', (lang) => {
    activeLang = lang;
    render(<WatchSpectraHomeCard />);
    const links = screen.getAllByRole('link');
    const hrefs = links.map((a) => a.getAttribute('href'));
    expect(hrefs).toContain(`${WATCH_SPECTRA_HOME_URL}/#/match/${WATCH_SPECTRA_DEMO_MATCH_ID}`);
    expect(hrefs).toContain(WATCH_SPECTRA_HOME_URL);
    if (lang === 'es') {
      expect(screen.getByText(/Visor 3D de replays de Dota 2 en el navegador/)).toBeTruthy();
    }
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });
});

describe('WatchSpectraMatchLink', () => {
  it.each<'subnav' | 'replay' | 'banner'>(['subnav', 'replay', 'banner'])(
    'links directly to the current match on WatchSpectra (%s variant)',
    (variant) => {
      render(<WatchSpectraMatchLink matchId="9108581318" lang="es" variant={variant} />);
      const link = screen.getByRole('link');
      expect(link.getAttribute('href')).toBe('https://watchspectra.com/#/match/9108581318');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    },
  );

  it('renders nothing for an invalid match ID', () => {
    const { container } = render(<WatchSpectraMatchLink matchId="not-a-match" lang="en" variant="banner" />);
    expect(container.firstChild).toBeNull();
  });
});
