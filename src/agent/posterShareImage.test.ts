// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DeepReview } from './api';
import { heroHue, posterPalette } from './heroHue';
import {
  POSTER_HEIGHT,
  POSTER_WIDTH,
  canCopyPosterImage,
  copyPosterPng,
  generatePosterPngBlob,
  posterFileName,
  renderPosterCanvas,
  wrapPosterText,
} from './posterShareImage';
import { ShareBar } from './ShareBar';

interface RecordedCanvas {
  fills: string[];
  gradientStops: string[];
  texts: string[];
  drawImageCalls: number;
  ctx: CanvasRenderingContext2D;
}

function makeFakeContext(opts: { throwOnDrawImage?: boolean } = {}): RecordedCanvas {
  const fills: string[] = [];
  const gradientStops: string[] = [];
  const texts: string[] = [];
  let drawImageCalls = 0;
  let currentFill = '';
  const makeGrad = () => ({ addColorStop: vi.fn((_off: number, color: string) => { gradientStops.push(color); }) });

  const ctx = {
    font: '16px sans-serif',
    textAlign: 'left' as CanvasTextAlign,
    textBaseline: 'alphabetic' as CanvasTextBaseline,
    get fillStyle() {
      return currentFill;
    },
    set fillStyle(val: string | CanvasGradient | CanvasPattern) {
      currentFill = typeof val === 'string' ? val : '[gradient]';
      if (typeof val === 'string') fills.push(val);
    },
    fillRect: vi.fn(),
    fillText: vi.fn((text: string) => {
      texts.push(String(text));
    }),
    measureText: vi.fn((text: string) => ({
      width: [...String(text)].reduce((acc, ch) => acc + (/[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 24 : 13), 0),
    })),
    createRadialGradient: vi.fn(makeGrad),
    createLinearGradient: vi.fn(makeGrad),
    strokeStyle: '',
    lineWidth: 1,
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arcTo: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(() => {
      drawImageCalls += 1;
      if (opts.throwOnDrawImage) throw new Error('tainted canvas');
    }),
  } as unknown as CanvasRenderingContext2D;

  return {
    fills,
    gradientStops,
    texts,
    get drawImageCalls() {
      return drawImageCalls;
    },
    ctx,
  };
}

function sampleReview(overrides: Partial<DeepReview> = {}): DeepReview {
  return {
    schema: 'dota2.ai/deep-review@1',
    match_id: 9100904020,
    lang: 'en',
    hero: 'beastmaster',
    verdict: 'Two mid-game BKB timings slipped and let Dire take control of Roshan.',
    findings: [
      {
        title: 'Delayed BKB timing before 24:00 Roshan',
        claim: 'Entering the 24:00 fight without BKB left you stunned through the entire initiation.',
        actions: [{ when: 'After Helm of the Overlord', do: 'Finish BKB right after Helm of the Overlord instead of starting Aghanim.', why: 'Secures 24:00 Roshan initiation.', items: ['black_king_bar'] }],
        headline: { value: '24:00', label: 'BKB timing' },
        evidence: [],
      },
      {
        title: 'Three solo deaths on bottom wave without vision',
        claim: 'Pushing past the tier-2 line with enemies off map cost three consecutive deaths.',
        actions: [{ when: 'Enemy cores are missing', do: 'Push only to the river when enemy cores are off the map.', why: 'Prevents solo pickoffs.' }],
        evidence: [],
      },
      {
        title: 'Roar saved too long in two decisive fights',
        claim: 'Holding Primal Roar until after allies fell let the enemy carry clean up.',
        actions: [{ when: 'Enemy BKB carry commits', do: 'Commit Roar on the first BKB carrier showing in range.', why: 'Stops the carry during spell immunity.' }],
        evidence: [],
      },
      {
        title: 'Fourth finding should be truncated from poster',
        claim: 'Should not appear on the 3-column poster sheet.',
        actions: [{ when: 'Always', do: 'Omitted because poster caps at 3 cards.', why: 'Poster limit.' }],
        evidence: [],
      },
    ],
    highlights: [],
    blind_spots: [],
    ...overrides,
  };
}

describe('wrapPosterText', () => {
  const monoMeasure = (s: string) => [...s].reduce((sum, ch) => sum + (/[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 20 : 10), 0);

  it('wraps English sentences on word boundaries', () => {
    const lines = wrapPosterText('Hold BKB until the second Roshan fight starts', 150, monoMeasure);
    expect(lines).toEqual([
      'Hold BKB until',
      'the second',
      'Roshan fight',
      'starts',
    ]);
  });

  it('wraps Chinese prose cleanly without spaces and avoids orphan punctuation', () => {
    const lines = wrapPosterText('中期两波团战没开出黑皇杖，导致肉山团被反打一波。', 160, monoMeasure);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const ln of lines) {
      expect(/^[，。！？：；、]/.test(ln)).toBe(false);
    }
    expect(lines.join('')).toBe('中期两波团战没开出黑皇杖，导致肉山团被反打一波。');
  });

  it('wraps Russian Cyrillic sentences cleanly', () => {
    const lines = wrapPosterText('Поздний БКБ перед вторым Рошаном решил исход драки', 180, monoMeasure);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.join(' ')).toBe('Поздний БКБ перед вторым Рошаном решил исход драки');
  });

  it('splits unbroken tokens wider than maxWidth and truncates cleanly with ellipsis at maxLines', () => {
    const longWord = wrapPosterText('Supercalifragilisticexpialidocious', 100, monoMeasure);
    expect(longWord.every((l) => monoMeasure(l) <= 100)).toBe(true);

    const capped = wrapPosterText('One two three four five six seven eight nine ten', 100, monoMeasure, 2);
    expect(capped).toHaveLength(2);
    expect(capped[1].endsWith('…')).toBe(true);
    expect(monoMeasure(capped[1])).toBeLessThanOrEqual(100);
  });

  it('returns empty array for blank input or non-positive width', () => {
    expect(wrapPosterText('   ', 200, monoMeasure)).toEqual([]);
    expect(wrapPosterText('hello', 0, monoMeasure)).toEqual([]);
  });
});

describe('posterFileName', () => {
  it('sanitizes match ID and hero slug', () => {
    expect(posterFileName('9100904020', 'Beastmaster')).toBe('dota2ai-9100904020-beastmaster.png');
    expect(posterFileName('88../12', 'anti_mage!!')).toBe('dota2ai-8812-anti_mage.png');
    expect(posterFileName('', '')).toBe('dota2ai-match-hero.png');
  });
});

describe('renderPosterCanvas & generatePosterPngBlob', () => {
  let fakeCanvas: RecordedCanvas;
  let blobOutput: Blob | null;

  beforeEach(() => {
    fakeCanvas = makeFakeContext();
    blobOutput = new Blob(['fake-png-bytes'], { type: 'image/png' });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeCanvas.ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(blobOutput));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('draws a 1200x900 poster using the hero palette, hero cutout, metadata, verdict, and at most 3 findings', async () => {
    const fakeImg = { naturalWidth: 600, naturalHeight: 600 } as unknown as CanvasImageSource;
    const loadImage = vi.fn(async () => fakeImg);
    const palette = posterPalette(heroHue('beastmaster'), 'dark');

    const canvas = await renderPosterCanvas({
      matchId: '9100904020',
      hero: 'beastmaster',
      heroName: 'Beastmaster',
      lang: 'en',
      review: sampleReview(),
      won: false,
      kda: [6, 9, 14],
      durationSec: 2541,
      loadImage,
    });

    expect(canvas.width).toBe(POSTER_WIDTH);
    expect(canvas.height).toBe(POSTER_HEIGHT);
    expect(loadImage).toHaveBeenCalledWith('/renders/beastmaster.webp');
    expect(fakeCanvas.drawImageCalls).toBe(1);
    expect(fakeCanvas.fills).toContain('#0b0e14');
    expect(fakeCanvas.fills).toContain('#111622');
    expect(fakeCanvas.fills).toContain('#131823');
    expect(fakeCanvas.fills).toContain('#e4b55c');
    expect(fakeCanvas.gradientStops).toContain(palette.heroDeep);
    expect(fakeCanvas.fills).toContain(palette.ink);
    expect(fakeCanvas.fills).toContain(palette.heroAccent);
    expect(fakeCanvas.texts).toContain('Defeat');
    expect(fakeCanvas.texts.some((t) => t.includes('Beastmaster') && t.includes('6/9/14') && t.includes('42:21'))).toBe(true);
    expect(fakeCanvas.texts).toContain('What to fix');
    expect(fakeCanvas.texts).toContain('24:00');
    expect(fakeCanvas.texts).toContain('BKB timing');
    expect(fakeCanvas.texts).toContain('dota2.ai');
    expect(fakeCanvas.texts).toContain('dota2.ai/r/9100904020');
    expect(fakeCanvas.texts.some((t) => t.includes('Fourth finding'))).toBe(false);
    expect(fakeCanvas.texts.some((t) => t.includes('Next-game focus'))).toBe(false);
  });

  it('degrades cleanly to a typographic monogram when the hero image fails to load or throws during drawImage', async () => {
    const canvasNull = await renderPosterCanvas({
      matchId: '100',
      hero: 'mars',
      heroName: '玛尔斯',
      lang: 'zh',
      review: sampleReview({
        verdict: '前期对线打出优势，但中期两次无视野带线葬送节奏。',
        findings: [],
        highlights: [{ title: '对线期压制敌方大哥补刀', detail: '10分钟经济领先1.5k。', evidence: [] }],
      }),
      won: true,
      showUrl: false,
      loadImage: async () => null,
    });
    expect(canvasNull.width).toBe(POSTER_WIDTH);
    expect(fakeCanvas.drawImageCalls).toBe(0);
    expect(fakeCanvas.texts).toContain('玛尔');
    expect(fakeCanvas.texts).toContain('胜利');
    expect(fakeCanvas.texts).toContain('这局打得好的');
    expect(fakeCanvas.texts).toContain('#100');
    expect(fakeCanvas.texts.some((t) => t.includes('dota2.ai/r/'))).toBe(false);

    // Also resilient when drawImage itself throws (e.g. CORS/tainted image)
    fakeCanvas = makeFakeContext({ throwOnDrawImage: true });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeCanvas.ctx);
    await renderPosterCanvas({
      matchId: '200',
      hero: 'puck',
      heroName: 'Puck',
      lang: 'ru',
      review: sampleReview({ findings: [], highlights: [] }),
      won: true,
      loadImage: async () => ({ naturalWidth: 400, naturalHeight: 400 } as unknown as CanvasImageSource),
    });
    expect(fakeCanvas.texts).toContain('P');
    expect(fakeCanvas.texts).toContain('Победа');
    expect(fakeCanvas.texts.some((t) => t.includes('Фокус на следующую игру'))).toBe(false);
  });

  it('encodes a PNG blob and throws clearly when canvas encoding fails', async () => {
    const blob = await generatePosterPngBlob({
      matchId: '9100904020',
      hero: 'beastmaster',
      lang: 'en',
      review: sampleReview(),
      loadImage: async () => null,
    });
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/png');

    blobOutput = null;
    await expect(
      generatePosterPngBlob({
        matchId: '9100904020',
        hero: 'beastmaster',
        lang: 'en',
        review: sampleReview(),
        loadImage: async () => null,
      }),
    ).rejects.toThrow(/Failed to encode poster PNG/);
  });
});

describe('ShareBar poster PNG actions', () => {
  let fakeCanvas: RecordedCanvas;
  const origClipboard = navigator.clipboard;
  const origClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  const origImage = globalThis.Image;

  beforeEach(() => {
    fakeCanvas = makeFakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeCanvas.ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['png'], { type: 'image/png' })));
    URL.createObjectURL = vi.fn(() => 'blob:mock-poster-url');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    // Avoid waiting 3.5s on Image timeout in jsdom: immediately trigger onerror so monogram fallback runs fast.
    class ImmediateFailImage {
      crossOrigin = '';
      decoding = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    (globalThis as { Image?: unknown }).Image = ImmediateFailImage;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true });
    if (origClipboardItem === undefined) {
      delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    } else {
      (globalThis as { ClipboardItem?: unknown }).ClipboardItem = origClipboardItem;
    }
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    (globalThis as { Image?: unknown }).Image = origImage;
  });

  it('downloads a poster PNG and fires report_shared analytics on Save poster PNG', async () => {
    delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    expect(canCopyPosterImage()).toBe(false);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));

    render(
      createElement(ShareBar, {
        matchId: '9100904020',
        hero: 'beastmaster',
        heroName: 'Beastmaster',
        lang: 'en',
        review: sampleReview(),
        won: false,
        kda: [6, 9, 14] as const,
        durationSec: 2541,
      }),
    );

    expect(screen.queryByRole('button', { name: 'Copy poster PNG' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save poster PNG' }));

    await waitFor(() => {
      expect(screen.getByText('Poster saved')).toBeTruthy();
    });
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);

    // Check analytics call recorded target: 'poster', method: 'download'
    const analyticsBodies = fetchSpy.mock.calls
      .filter(([url]) => String(url).includes('/api/events'))
      .map(([, init]) => JSON.parse(String(init?.body ?? '{}')));
    expect(analyticsBodies.some((b) => b.event === 'report_shared' && b.props?.target === 'poster' && b.props?.method === 'download')).toBe(true);
  });

  it('copies poster PNG to clipboard when ClipboardItem is supported, and degrades to download when clipboard rejects', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { write, writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    class MockClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
      }
    }
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = MockClipboardItem;
    expect(canCopyPosterImage()).toBe(true);

    const { rerender } = render(
      createElement(ShareBar, {
        matchId: '9100904020',
        hero: 'beastmaster',
        heroName: '兽王',
        lang: 'zh',
        review: sampleReview(),
        won: false,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '复制海报图' }));
    await waitFor(() => {
      expect(screen.getByText('海报图已复制')).toBeTruthy();
    });
    expect(write).toHaveBeenCalledTimes(1);
    const writtenItem = write.mock.calls[0][0][0] as MockClipboardItem;
    expect(writtenItem.data['image/png']).toBeInstanceOf(Blob);

    // Now simulate clipboard.write rejection -> falls back to Save PNG download + helpful note
    write.mockRejectedValueOnce(new Error('NotAllowedError'));
    rerender(
      createElement(ShareBar, {
        matchId: '9100904020',
        hero: 'beastmaster',
        heroName: 'Beastmaster',
        lang: 'en',
        review: sampleReview(),
        won: false,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy poster PNG' }));
    await waitFor(() => {
      expect(screen.getByText('Clipboard image copy was unavailable — saved the PNG file instead.')).toBeTruthy();
    });
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });

  it('reports an error cleanly without crashing if poster encoding fails', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(null));
    render(
      createElement(ShareBar, {
        matchId: '9100904020',
        hero: 'beastmaster',
        lang: 'en',
        review: sampleReview(),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save poster PNG' }));
    await waitFor(() => {
      expect(screen.getByText('Could not generate the poster image right now. Try copying the text summary instead.')).toBeTruthy();
    });
  });
});

describe('copyPosterPng helper', () => {
  const origClipboard = navigator.clipboard;
  const origClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true });
    if (origClipboardItem === undefined) {
      delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    } else {
      (globalThis as { ClipboardItem?: unknown }).ClipboardItem = origClipboardItem;
    }
  });

  it('returns false when ClipboardItem is unavailable', async () => {
    delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    await expect(copyPosterPng(new Blob(['x'], { type: 'image/png' }))).resolves.toBe(false);
  });
});
