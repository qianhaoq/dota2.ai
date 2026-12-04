import { describe, it, expect } from 'vitest';
import { normalizeMatchId, parseMatchId } from '../../packages/review-engine/src/parseMatchId.js';

describe('parseMatchId — raw ids', () => {
  it('parses a plain numeric id (string or number)', () => {
    expect(parseMatchId('8985182860')).toBe(8985182860);
    expect(parseMatchId(8985182860 as unknown as string)).toBe(8985182860);
  });

  it('trims surrounding whitespace', () => {
    expect(parseMatchId('  8985182860\n')).toBe(8985182860);
  });

  it('returns null for empty or non-match input', () => {
    expect(parseMatchId('')).toBeNull();
    expect(parseMatchId(null)).toBeNull();
    expect(parseMatchId(undefined)).toBeNull();
    expect(parseMatchId('not a match id')).toBeNull();
  });
});

describe('parseMatchId — pasted match URLs', () => {
  it('parses OpenDota URLs with or without scheme / www / trailing path / query', () => {
    expect(parseMatchId('https://www.opendota.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('https://opendota.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('http://www.opendota.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('opendota.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('www.opendota.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('https://www.opendota.com/matches/8985182860/overview')).toBe(8985182860);
    expect(parseMatchId('https://www.opendota.com/matches/8985182860?tab=benchmarks')).toBe(8985182860);
  });

  it('parses Dotabuff URLs with or without scheme / www / trailing path / query', () => {
    expect(parseMatchId('https://www.dotabuff.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('dotabuff.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('https://www.dotabuff.com/matches/8985182860/items')).toBe(8985182860);
    expect(parseMatchId('https://www.dotabuff.com/matches/8985182860?lobby_type=ranked')).toBe(8985182860);
  });

  it('parses STRATZ URLs with or without scheme / www / trailing path / query', () => {
    expect(parseMatchId('https://stratz.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('https://www.stratz.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('stratz.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('https://www.stratz.com/matches/8985182860/benchmarks')).toBe(8985182860);
    expect(parseMatchId('https://www.stratz.com/matches/8985182860?lang=zh-CN')).toBe(8985182860);
  });

  it('is case-insensitive on the host', () => {
    expect(parseMatchId('https://WWW.STRATZ.COM/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('OpenDota.com/matches/8985182860')).toBe(8985182860);
  });

  it('rejects unknown hosts and non-match paths on known hosts', () => {
    expect(parseMatchId('https://evil.test/matches/8985182860')).toBeNull();
    expect(parseMatchId('https://opendota.com/heroes/8985182860')).toBeNull();
    expect(parseMatchId('https://stratz.com/matches/not-a-number')).toBeNull();
    expect(parseMatchId('https://dotabuff.com/matches/')).toBeNull();
  });

  it('requires a hostname boundary: exact domain or real subdomain only', () => {
    expect(parseMatchId('https://evilstratz.com/matches/8985182860')).toBeNull();
    expect(parseMatchId('https://opendota.com.evil.test/matches/8985182860')).toBeNull();
    expect(parseMatchId('https://notdotabuff.com/matches/8985182860')).toBeNull();
    expect(parseMatchId('https://evil.test/?u=stratz.com/matches/8985182860')).toBeNull();
    expect(parseMatchId('https://api.opendota.com/matches/8985182860')).toBe(8985182860);
    expect(parseMatchId('https://zh.dotabuff.com/matches/8985182860/builds')).toBe(8985182860);
  });

  it('parses dota2.ai review/match URLs and normalizes string IDs strictly (#485)', () => {
    expect(parseMatchId('https://dota2.ai/r/8985182860?hero=beastmaster&lang=zh')).toBe(8985182860);
    expect(parseMatchId('https://www.dota2.ai/match/8985182860')).toBe(8985182860);
    expect(parseMatchId('https://evildota2.ai/r/8985182860')).toBeNull();
    expect(parseMatchId('https://dota2.ai.evil.test/r/8985182860')).toBeNull();
    expect(parseMatchId('https://dota2.ai/p/8985182860')).toBeNull();

    expect(normalizeMatchId('  8985182860  ')).toBe('8985182860');
    expect(normalizeMatchId('#8985182860')).toBe('8985182860');
    expect(normalizeMatchId('https://dota2.ai/r/8985182860?hero=ursa')).toBe('8985182860');
    expect(normalizeMatchId('https://www.opendota.com/matches/8985182860')).toBe('8985182860');
    expect(normalizeMatchId('javascript://dota2.ai/r/8985182860')).toBeNull();
    expect(normalizeMatchId('../1')).toBeNull();
    expect(normalizeMatchId('0')).toBeNull();
  });

  it('parses WatchSpectra 3D replay hash & path URLs strictly', () => {
    expect(parseMatchId('https://watchspectra.com/#/match/9108581318')).toBe(9108581318);
    expect(parseMatchId('watchspectra.com/#/match/9108581318')).toBe(9108581318);
    expect(parseMatchId('https://www.watchspectra.com/#/match/9108581318?t=120')).toBe(9108581318);
    expect(parseMatchId('https://watchspectra.com/match/9108581318')).toBe(9108581318);
    expect(normalizeMatchId('https://watchspectra.com/#/match/9108581318')).toBe('9108581318');
    expect(normalizeMatchId('https://www.watchspectra.com/#/match/9108581318/overview')).toBe('9108581318');

    expect(parseMatchId('https://evilwatchspectra.com/#/match/9108581318')).toBeNull();
    expect(parseMatchId('https://watchspectra.com.evil.test/#/match/9108581318')).toBeNull();
    expect(normalizeMatchId('https://watchspectra.com/#/match/0')).toBeNull();
    expect(normalizeMatchId('https://watchspectra.com/#/heroes/9108581318')).toBeNull();
    expect(normalizeMatchId('https://watchspectra.com/heroes/#/match/9108581318')).toBeNull();
    expect(parseMatchId('https://watchspectra.com/heroes/#/match/9108581318')).toBeNull();
  });
});
