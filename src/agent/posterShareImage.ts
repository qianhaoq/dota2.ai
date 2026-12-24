/**
 * Client-side Canvas generator for shareable 1200×900 editorial poster PNG cards.
 * Uses the exact hero OKLCH→sRGB palette from `heroHue.ts` and draws ONLY verified
 * review fields (verdict, up to 3 finding headlines/titles, scoreboard K/D/A & duration).
 * Zero server cost; degrades gracefully when hero render images fail or in headless/jsdom.
 */
import type { DeepReview } from './api';
import { heroHue, posterPalette } from './heroHue';
import { renderUrl } from './PosterHeader';

export type PosterLang = 'en' | 'zh' | 'ru' | 'es';

export interface PosterShareOptions {
  matchId: string;
  hero: string;
  heroName?: string | null;
  lang: PosterLang;
  review: DeepReview;
  won?: boolean | null;
  kda?: readonly [number, number, number] | null;
  durationSec?: number | null;
  /** Runtime surface (`'web'` | `'dsh'`). Controls `/renders/<hero>.webp` origin. */
  surface?: string;
  /** Whether to show `dota2.ai/r/<matchId>` in the footer (omit for local-only DSH reviews). */
  showUrl?: boolean;
  /** Optional custom image loader (used by tests to simulate load/failure deterministically). */
  loadImage?: (src: string) => Promise<CanvasImageSource | null>;
}

export const POSTER_WIDTH = 1200;
export const POSTER_HEIGHT = 900;

const FONT_STACK = "'Plus Jakarta Sans', 'Noto Sans SC', 'Golos Text', system-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif";
const DISPLAY_FONT_STACK = "'Cinzel', 'Noto Sans SC', 'Golos Text', serif";
const OBSIDIAN_BG = '#0b0e14';
const OBSIDIAN_SHEET = '#111622';
const OBSIDIAN_PANEL = '#131823';
const OBSIDIAN_FOOTER = '#0d121c';
const INK_PRIMARY = '#eef2f8';
const INK_SECONDARY = '#a9b6cc';
const AEGIS_GOLD = '#e4b55c';
const RADIANT_GREEN = '#47d176';
const DIRE_RED = '#f06055';

const COPY = {
  victory: { en: 'Victory', zh: '胜利', ru: 'Победа', es: 'Victoria' },
  defeat: { en: 'Defeat', zh: '败北', ru: 'Поражение', es: 'Derrota' },
  fixes: { en: 'What to fix', zh: '问题与改法', ru: 'Что исправить', es: 'Qué corregir' },
  good: { en: 'What you did well', zh: '这局打得好的', ru: 'Что получилось хорошо', es: 'Lo que hiciste bien' },
  tagline: {
    en: 'AI Dota 2 Replay Coach',
    zh: 'AI 刀塔录像复盘教练',
    ru: 'ИИ-тренер по реплеям Dota 2',
    es: 'Entrenador IA de repeticiones de Dota 2',
  },
} as const;

const CJK_CHAR_RE = /[\u2e80-\u9fff\u3040-\u30ff\uac00-\ud7af\uff00-\uffef]/;
const NO_LINE_START_PUNCT_RE = /^[，。！？：；、）》」』】.,!?;:)\]}%»]/;

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Sanitize filename for downloaded poster PNG (`dota2ai-<matchId>-<hero>.png`). */
export function posterFileName(matchId: string, hero: string): string {
  const id = String(matchId || 'match').replace(/[^a-zA-Z0-9_-]/g, '') || 'match';
  const h = String(hero || 'hero').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'hero';
  return `dota2ai-${id}-${h}.png`;
}

/** True when the browser supports copying `image/png` directly into the clipboard. */
export function canCopyPosterImage(): boolean {
  return (
    typeof navigator !== 'undefined'
    && typeof navigator.clipboard?.write === 'function'
    && typeof ClipboardItem !== 'undefined'
  );
}

/**
 * Wrap mixed CJK + Latin/Cyrillic prose cleanly to `maxWidth` pixels.
 * - Splits Latin/Cyrillic on whitespace, falling back to character splits for ultra-long tokens.
 * - Wraps CJK characters naturally without requiring spaces, avoiding orphan leading punctuation.
 * - Truncates cleanly with `…` when `maxLines` is exceeded.
 */
export function wrapPosterText(
  rawText: string,
  maxWidth: number,
  measure: (text: string) => number,
  maxLines?: number,
): string[] {
  const cleaned = String(rawText ?? '').replace(/\r\n/g, '\n').trim();
  if (!cleaned || maxWidth <= 0) return [];

  const paragraphs = cleaned.split('\n').map((p) => p.trim()).filter(Boolean);
  const lines: string[] = [];

  const tokenize = (para: string): string[] => {
    const tokens: string[] = [];
    let buf = '';
    const flush = () => {
      if (buf) {
        tokens.push(buf);
        buf = '';
      }
    };
    for (const ch of para) {
      if (/\s/.test(ch)) {
        flush();
        if (tokens.length > 0 && tokens[tokens.length - 1] !== ' ') tokens.push(' ');
      } else if (CJK_CHAR_RE.test(ch)) {
        flush();
        tokens.push(ch);
      } else {
        buf += ch;
      }
    }
    flush();
    return tokens;
  };

  for (const para of paragraphs) {
    const tokens = tokenize(para);
    let current = '';

    const pushLine = (line: string) => {
      const trimmed = line.trim();
      if (trimmed) lines.push(trimmed);
    };

    for (const tok of tokens) {
      if (tok === ' ') {
        if (current && !current.endsWith(' ')) current += ' ';
        continue;
      }
      const candidate = current ? `${current}${tok}` : tok;
      if (measure(candidate) <= maxWidth) {
        current = candidate;
        continue;
      }
      // Keep closing / trailing punctuation attached to the current line if it barely fits.
      if (current && NO_LINE_START_PUNCT_RE.test(tok) && measure(candidate) <= maxWidth * 1.06) {
        current = candidate;
        continue;
      }
      if (current) {
        pushLine(current);
        current = '';
      }
      // Single token wider than maxWidth: split by grapheme/character.
      if (measure(tok) > maxWidth) {
        let piece = '';
        for (const ch of tok) {
          const next = piece + ch;
          if (piece && measure(next) > maxWidth) {
            pushLine(piece);
            piece = ch;
          } else {
            piece = next;
          }
        }
        current = piece;
      } else {
        current = tok;
      }
    }
    if (current) pushLine(current);
  }

  if (maxLines && maxLines > 0 && lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1].replace(/[，。！？：；、.,;:!?¿¡\s]+$/u, '');
    while (last.length > 1 && measure(`${last}…`) > maxWidth) {
      last = [...last].slice(0, -1).join('').trimEnd();
    }
    kept[maxLines - 1] = `${last}…`;
    return kept;
  }

  return lines;
}

function defaultLoadImage(src: string): Promise<CanvasImageSource | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: CanvasImageSource | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const timer = setTimeout(() => finish(null), 3500);
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) finish(img);
      else finish(null);
    };
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function imageDimensions(img: CanvasImageSource): { w: number; h: number } | null {
  const anyImg = img as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };
  const w = Number(anyImg.naturalWidth || anyImg.width || 0);
  const h = Number(anyImg.naturalHeight || anyImg.height || 0);
  return w > 0 && h > 0 ? { w, h } : null;
}

/** Render a 1200×900 editorial match review poster onto a fresh HTMLCanvasElement. */
export async function renderPosterCanvas(opts: PosterShareOptions): Promise<HTMLCanvasElement> {
  if (typeof document === 'undefined') {
    throw new Error('Poster canvas requires a browser document');
  }
  const canvas = document.createElement('canvas');
  canvas.width = POSTER_WIDTH;
  canvas.height = POSTER_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  // Wait briefly for loaded web fonts without ever blocking if unavailable.
  try {
    await Promise.race([
      document.fonts?.ready ?? Promise.resolve(),
      new Promise((r) => setTimeout(r, 400)),
    ]);
  } catch { /* ignore font readiness errors */ }

  const lang: PosterLang = opts.lang === 'zh' || opts.lang === 'ru' || opts.lang === 'es' ? opts.lang : 'en';
  const palette = posterPalette(heroHue(opts.hero), 'dark');
  const heroName = (opts.heroName ?? '').trim() || (opts.review.hero ?? opts.hero).replace(/_/g, ' ');
  const loader = opts.loadImage ?? defaultLoadImage;
  const renderSrc = renderUrl(opts.hero, opts.surface ?? 'web');
  const heroImg = await loader(renderSrc).catch(() => null);

  const HERO_BAND_H = 478;
  const FOOTER_H = 62;
  const FOOTER_Y = POSTER_HEIGHT - FOOTER_H;
  const PAD_X = 60;

  // 1. Top Hero Poster Band (Obsidian Forge dark volcanic ground + 127-hero backlit aura)
  const heroBandGrad = ctx.createLinearGradient(0, 0, POSTER_WIDTH, HERO_BAND_H);
  heroBandGrad.addColorStop(0, OBSIDIAN_BG);
  heroBandGrad.addColorStop(0.56, palette.heroDeep);
  heroBandGrad.addColorStop(1, hexToRgba(palette.hero, 0.44));
  ctx.fillStyle = OBSIDIAN_BG;
  ctx.fillRect(0, 0, POSTER_WIDTH, HERO_BAND_H);
  ctx.fillStyle = heroBandGrad;
  ctx.fillRect(0, 0, POSTER_WIDTH, HERO_BAND_H);

  const glow = ctx.createRadialGradient(
    POSTER_WIDTH * 0.82,
    HERO_BAND_H * 0.68,
    24,
    POSTER_WIDTH * 0.82,
    HERO_BAND_H * 0.66,
    520,
  );
  glow.addColorStop(0, hexToRgba(palette.hero, 0.58));
  glow.addColorStop(0.52, hexToRgba(palette.heroAccent, 0.2));
  glow.addColorStop(1, hexToRgba(palette.heroDeep, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, POSTER_WIDTH, HERO_BAND_H);

  // Subtle Dota 2 river diagonal tactical contour lines behind the hero cutout
  if (typeof ctx.lineTo === 'function') {
    ctx.save();
    ctx.strokeStyle = hexToRgba(AEGIS_GOLD, 0.16);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(640, 0);
    ctx.lineTo(POSTER_WIDTH, HERO_BAND_H);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(216, 228, 248, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(720, 0);
    ctx.lineTo(POSTER_WIDTH, HERO_BAND_H - 96);
    ctx.stroke();
    ctx.restore();
  }

  // Top 3px forged Aegis-gold -> hero-accent rim light
  const topRim = ctx.createLinearGradient(0, 0, POSTER_WIDTH, 0);
  topRim.addColorStop(0, palette.heroAccent);
  topRim.addColorStop(0.55, AEGIS_GOLD);
  topRim.addColorStop(1, palette.hero);
  ctx.fillStyle = topRim;
  ctx.fillRect(0, 0, POSTER_WIDTH, 3);

  // 2. Hero Cutout on the right (or crisp typographic monogram fallback)
  let drewHeroImage = false;
  if (heroImg) {
    const dims = imageDimensions(heroImg);
    if (dims) {
      const boxX = 700;
      const boxY = 18;
      const boxW = POSTER_WIDTH - boxX - 8;
      const boxH = HERO_BAND_H - boxY + 12;
      const scale = Math.min(boxW / dims.w, boxH / dims.h);
      const drawW = dims.w * scale;
      const drawH = dims.h * scale;
      const dx = POSTER_WIDTH - drawW - 12;
      const dy = HERO_BAND_H - drawH + 10;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, POSTER_WIDTH, HERO_BAND_H);
      ctx.clip();
      try {
        ctx.drawImage(heroImg, dx, dy, drawW, drawH);
        drewHeroImage = true;
      } catch {
        drewHeroImage = false;
      }
      ctx.restore();
    }
  }
  if (!drewHeroImage) {
    const initials = [...heroName.trim()].slice(0, CJK_CHAR_RE.test(heroName) ? 2 : 1).join('').toUpperCase() || 'D2';
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, POSTER_WIDTH, HERO_BAND_H);
    ctx.clip();
    ctx.font = `900 250px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(initials, POSTER_WIDTH - 48, HERO_BAND_H - 28);
    ctx.restore();
  }

  // 3. Top-left match metadata strip (Win/Loss pill + Hero + KDA + Duration + Match ID)
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let cursorX = PAD_X;
  const metaY = 68;

  if (typeof opts.won === 'boolean') {
    const resultText = COPY[opts.won ? 'victory' : 'defeat'][lang];
    ctx.font = `800 20px ${FONT_STACK}`;
    const pillPadX = 18;
    const pillH = 38;
    const pillW = Math.ceil(ctx.measureText(resultText).width) + pillPadX * 2;
    drawRoundedRect(ctx, cursorX, metaY - pillH / 2, pillW, pillH, 8);
    ctx.fillStyle = hexToRgba(opts.won ? RADIANT_GREEN : DIRE_RED, 0.16);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(opts.won ? RADIANT_GREEN : DIRE_RED, 0.55);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = opts.won ? RADIANT_GREEN : DIRE_RED;
    ctx.fillText(resultText, cursorX + pillPadX, metaY + 1);
    cursorX += pillW + 16;
  }

  const metaBits: string[] = [heroName];
  if (Array.isArray(opts.kda) && opts.kda.length >= 3 && opts.kda.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    metaBits.push(`${opts.kda[0]}/${opts.kda[1]}/${opts.kda[2]}`);
  }
  if (typeof opts.durationSec === 'number' && Number.isFinite(opts.durationSec) && opts.durationSec >= 0) {
    metaBits.push(formatClock(opts.durationSec));
  }
  if (opts.matchId) {
    metaBits.push(`#${opts.matchId}`);
  }

  ctx.font = `700 22px ${FONT_STACK}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  const metaLine = wrapPosterText(metaBits.join('  ·  '), POSTER_WIDTH - cursorX - 360, (s) => ctx.measureText(s).width, 1)[0] ?? '';
  ctx.fillText(metaLine, cursorX, metaY + 1);

  // 4. Bold Editorial Verdict Headline (left side, zero overlap with hero cutout)
  const verdictRaw = typeof opts.review.verdict === 'string' && opts.review.verdict.trim()
    ? opts.review.verdict.trim()
    : heroName;
  const verdictMaxW = 636;
  const candidateSizes = lang === 'zh' ? [48, 42, 37, 33] : [45, 39, 34, 30];
  let chosenSize = candidateSizes[candidateSizes.length - 1];
  let verdictLines: string[] = [];
  for (const size of candidateSizes) {
    ctx.font = `${lang === 'zh' ? 900 : 800} ${size}px ${FONT_STACK}`;
    const wrapped = wrapPosterText(verdictRaw, verdictMaxW, (s) => ctx.measureText(s).width);
    if (wrapped.length <= 4) {
      chosenSize = size;
      verdictLines = wrapped;
      break;
    }
  }
  if (verdictLines.length === 0) {
    ctx.font = `${lang === 'zh' ? 900 : 800} ${chosenSize}px ${FONT_STACK}`;
    verdictLines = wrapPosterText(verdictRaw, verdictMaxW, (s) => ctx.measureText(s).width, 5);
  }

  const lineHeight = Math.round(chosenSize * (lang === 'zh' ? 1.28 : 1.18));
  const totalVerdictH = verdictLines.length * lineHeight;
  const verdictZoneTop = 122;
  const verdictZoneH = HERO_BAND_H - verdictZoneTop - 42;
  const startY = verdictZoneTop + Math.max(0, Math.round((verdictZoneH - totalVerdictH) / 2)) + Math.round(chosenSize * 0.45);

  ctx.font = `${lang === 'zh' ? 900 : 800} ${chosenSize}px ${FONT_STACK}`;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  verdictLines.forEach((ln, idx) => {
    ctx.fillText(ln, PAD_X, startY + idx * lineHeight);
  });

  // 5. Lower Obsidian Forge Slate Sheet (#111622) with framed #131823 tactical finding columns
  ctx.fillStyle = OBSIDIAN_SHEET;
  ctx.fillRect(0, HERO_BAND_H, POSTER_WIDTH, FOOTER_Y - HERO_BAND_H);

  // Aegis-gold & hero-accent divider ribbon between hero band and tactical sheet
  const seamGrad = ctx.createLinearGradient(0, 0, POSTER_WIDTH, 0);
  seamGrad.addColorStop(0, AEGIS_GOLD);
  seamGrad.addColorStop(0.5, palette.heroAccent);
  seamGrad.addColorStop(1, hexToRgba(AEGIS_GOLD, 0.25));
  ctx.fillStyle = seamGrad;
  ctx.fillRect(0, HERO_BAND_H, POSTER_WIDTH, 2);

  const findings = (Array.isArray(opts.review.findings) ? opts.review.findings : [])
    .filter((f) => f && typeof f.title === 'string' && f.title.trim())
    .slice(0, 3);
  const highlights = findings.length === 0
    ? (Array.isArray(opts.review.highlights) ? opts.review.highlights : [])
      .filter((h) => h && typeof h.title === 'string' && h.title.trim())
      .slice(0, 3)
    : [];
  const cards = findings.length > 0
    ? findings.map((f) => ({
      headline: f.headline?.value && f.headline?.label ? f.headline : null,
      title: f.title.trim(),
      detail: typeof f.claim === 'string' ? f.claim.trim() : '',
      sub: Array.isArray(f.actions) && typeof f.actions[0]?.do === 'string' ? f.actions[0].do.trim() : '',
    }))
    : highlights.map((h) => ({
      headline: h.headline?.value && h.headline?.label ? h.headline : null,
      title: h.title.trim(),
      detail: '',
      sub: typeof h.detail === 'string' ? h.detail.trim() : '',
    }));

  const sectionLabel = findings.length > 0
    ? COPY.fixes[lang]
    : highlights.length > 0
      ? COPY.good[lang]
      : '';

  const sheetBottom = FOOTER_Y - 22;

  if (sectionLabel) {
    ctx.font = `800 17px ${FONT_STACK}`;
    ctx.fillStyle = AEGIS_GOLD;
    ctx.textBaseline = 'top';
    ctx.fillText(sectionLabel, PAD_X, HERO_BAND_H + 22);
  }

  const contentTop = HERO_BAND_H + 54;
  const contentW = POSTER_WIDTH - PAD_X * 2;
  const cardH = Math.max(120, sheetBottom - contentTop);

  if (cards.length > 0) {
    const colGap = 20;
    const colW = (contentW - colGap * (cards.length - 1)) / cards.length;
    const cardPadX = 22;
    const cardPadTop = 20;
    const innerW = colW - cardPadX * 2;
    const cardBottom = contentTop + cardH - 16;

    cards.forEach((card, idx) => {
      const colX = PAD_X + idx * (colW + colGap);

      // Chiseled Obsidian Forge card panel (#131823)
      drawRoundedRect(ctx, colX, contentTop, colW, cardH, 12);
      ctx.fillStyle = OBSIDIAN_PANEL;
      ctx.fill();
      ctx.strokeStyle = 'rgba(216, 228, 248, 0.12)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Subtle 2px top hero-accent specular hairline on each card
      ctx.fillStyle = idx === 0 ? AEGIS_GOLD : palette.heroAccent;
      ctx.fillRect(colX + 14, contentTop, Math.max(36, colW - 28), 2);

      let y = contentTop + cardPadTop;
      const textX = colX + cardPadX;

      if (card.headline) {
        const val = card.headline.value.trim();
        const figSize = [...val].length <= 6 ? 36 : 27;
        ctx.font = `800 ${figSize}px ${DISPLAY_FONT_STACK}`;
        ctx.fillStyle = palette.ink;
        ctx.textBaseline = 'top';
        const valLine = wrapPosterText(val, innerW, (s) => ctx.measureText(s).width, 1)[0] ?? val;
        ctx.fillText(valLine, textX, y);
        y += figSize + 5;

        ctx.font = `700 14.5px ${FONT_STACK}`;
        ctx.fillStyle = palette.heroAccent;
        const lblLines = wrapPosterText(card.headline.label.trim(), innerW, (s) => ctx.measureText(s).width, 1);
        for (const ln of lblLines) {
          ctx.fillText(ln, textX, y);
          y += 20;
        }
        y += 6;

        ctx.font = `800 19px ${FONT_STACK}`;
        ctx.fillStyle = INK_PRIMARY;
        const titleLines = wrapPosterText(card.title, innerW, (s) => ctx.measureText(s).width, 2);
        for (const ln of titleLines) {
          ctx.fillText(ln, textX, y);
          y += 25;
        }
        if (card.sub && y + 24 < cardBottom) {
          y += 10;
          ctx.font = `500 15.5px ${FONT_STACK}`;
          const maxSubLines = Math.min(3, Math.max(1, Math.floor((cardBottom - y) / 22)));
          const subLines = wrapPosterText(card.sub, innerW - 14, (s) => ctx.measureText(s).width, maxSubLines);
          if (subLines.length > 0) {
            // Aegis-gold vertical hairline framing the actionable fix excerpt
            ctx.fillStyle = AEGIS_GOLD;
            ctx.fillRect(textX, y + 2, 3, subLines.length * 22 - 4);
            ctx.fillStyle = INK_PRIMARY;
            for (const ln of subLines) {
              ctx.fillText(ln, textX + 14, y);
              y += 22;
            }
          }
        }
      } else {
        ctx.font = `800 22px ${FONT_STACK}`;
        ctx.fillStyle = INK_PRIMARY;
        ctx.textBaseline = 'top';
        const titleLines = wrapPosterText(card.title, innerW, (s) => ctx.measureText(s).width, 2);
        for (const ln of titleLines) {
          ctx.fillText(ln, textX, y);
          y += 30;
        }
        if (card.detail && y + 48 < cardBottom) {
          y += 6;
          ctx.font = `500 15px ${FONT_STACK}`;
          ctx.fillStyle = INK_SECONDARY;
          const detailLines = wrapPosterText(card.detail, innerW, (s) => ctx.measureText(s).width, 3);
          for (const ln of detailLines) {
            ctx.fillText(ln, textX, y);
            y += 22;
          }
        }
        if (card.sub && y + 24 < cardBottom) {
          y += 12;
          ctx.font = `600 15.5px ${FONT_STACK}`;
          const maxSubLines = Math.min(3, Math.max(1, Math.floor((cardBottom - y) / 22)));
          const subLines = wrapPosterText(card.sub, innerW - 14, (s) => ctx.measureText(s).width, maxSubLines);
          if (subLines.length > 0) {
            ctx.fillStyle = AEGIS_GOLD;
            ctx.fillRect(textX, y + 2, 3, subLines.length * 22 - 4);
            ctx.fillStyle = INK_PRIMARY;
            for (const ln of subLines) {
              ctx.fillText(ln, textX + 14, y);
              y += 22;
            }
          }
        }
      }
    });
  }

  // 6. Refined Brand Signature Footer (#0d121c)
  ctx.fillStyle = OBSIDIAN_FOOTER;
  ctx.fillRect(0, FOOTER_Y, POSTER_WIDTH, FOOTER_H);
  ctx.fillStyle = 'rgba(216, 228, 248, 0.12)';
  ctx.fillRect(0, FOOTER_Y, POSTER_WIDTH, 1);

  const footCenterY = FOOTER_Y + FOOTER_H / 2 + 1;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // Crisp Aegis-gold diamond emblem beside dota2.ai wordmark
  if (typeof ctx.lineTo === 'function') {
    ctx.save();
    ctx.fillStyle = AEGIS_GOLD;
    ctx.beginPath();
    ctx.moveTo(PAD_X + 7, footCenterY - 7);
    ctx.lineTo(PAD_X + 14, footCenterY);
    ctx.lineTo(PAD_X + 7, footCenterY + 7);
    ctx.lineTo(PAD_X, footCenterY);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  const brandX = PAD_X + 24;
  ctx.font = `800 22px ${DISPLAY_FONT_STACK}`;
  ctx.fillStyle = INK_PRIMARY;
  ctx.fillText('dota2.ai', brandX, footCenterY);
  const brandW = ctx.measureText('dota2.ai').width;

  ctx.font = `600 15.5px ${FONT_STACK}`;
  ctx.fillStyle = INK_SECONDARY;
  ctx.fillText(`  ·  ${COPY.tagline[lang]}`, brandX + brandW + 4, footCenterY);

  ctx.textAlign = 'right';
  ctx.font = `700 16px ${FONT_STACK}`;
  ctx.fillStyle = palette.heroAccent;
  const rightStamp = opts.showUrl !== false && opts.matchId
    ? `dota2.ai/r/${opts.matchId}`
    : opts.matchId
      ? `#${opts.matchId}`
      : 'dota2.ai';
  ctx.fillText(rightStamp, POSTER_WIDTH - PAD_X, footCenterY);

  return canvas;
}

/** Generate a PNG `Blob` for the review poster card on the client. */
export async function generatePosterPngBlob(opts: PosterShareOptions): Promise<Blob> {
  const canvas = await renderPosterCanvas(opts);
  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((b) => resolve(b), 'image/png');
    } else {
      resolve(null);
    }
  });
  if (!blob) {
    throw new Error('Failed to encode poster PNG');
  }
  return blob;
}

/** Trigger a browser download for a generated PNG blob. */
export function downloadPosterPng(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Copy a PNG blob to the clipboard via Async Clipboard API (`ClipboardItem`). Returns false if unsupported/denied. */
export async function copyPosterPng(blob: Blob): Promise<boolean> {
  if (!canCopyPosterImage()) return false;
  try {
    const item = new ClipboardItem({ 'image/png': blob });
    await navigator.clipboard.write([item]);
    return true;
  } catch {
    return false;
  }
}
