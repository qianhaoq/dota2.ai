import { describe, expect, it } from 'vitest';
import { checkHostCompatibility } from '../scripts/hostCompatibility.mjs';
import { releaseManifest } from '../scripts/pack.mjs';
import { readFileSync } from 'node:fs';

// Independent golden values. Keep all existing floors, ceilings and the 0.2 peer splits.
const engine = '>=0.2.1-rc.3 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0';
const peer = '>=0.2.1-rc.3 <0.2.2 || >=0.2.2-0 <0.2.3 || >=0.2.3-0 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0';
const names = ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-typert-protocol'];
function candidate(...versions) {
  const suffix = versions.map(v => ' || ' + v).join('');
  return {
    engines: { dsh: engine + suffix },
    peerDependencies: Object.fromEntries(names.map(name => [name, peer + suffix])),
  };
}

describe('DSH host upgrade contract', () => {
  it('keeps the original accepted and rejected boundaries even when the next host fits', () => {
    const { accepted, rejected } = checkHostCompatibility(candidate(), '0.4.0-rc.3');
    expect([...accepted]).toEqual(['0.2.1-rc.3', '0.2.2-rc.5', '0.3.0-rc.1', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.0-rc.3']);
    expect([...rejected]).toEqual(['0.2.1-rc.2', '0.3.0-rc.0', '0.4.0-rc.0', '0.5.0-rc.1', '0.5.0', '0.5.0-rc.2']);
  });

  it('admits just the selected rc, rejects adjacent versions and retains earlier exact pins', () => {
    const first = checkHostCompatibility(candidate('0.5.0-rc.1'), '0.5.0-rc.1');
    expect(first.accepted.has('0.5.0-rc.1')).toBe(true);
    expect(first.rejected.has('0.5.0-rc.1')).toBe(false);
    expect(first.rejected.has('0.5.0-rc.2')).toBe(true);
    expect(first.rejected.has('0.5.0')).toBe(true);
    const later = checkHostCompatibility(candidate('0.5.0-rc.1', '0.5.0'), '0.5.0');
    expect(later.accepted.has('0.5.0-rc.1')).toBe(true);
    expect(later.accepted.has('0.5.0')).toBe(true);
    for (const v of ['0.5.0-rc.2', '0.5.1', '0.6.0']) expect(later.rejected.has(v)).toBe(true);
  });

  it.each(names)('requires exact peer parity for %s, including in the actual pack path', name => {
    const pkg = candidate('0.5.0-rc.2');
    pkg.peerDependencies[name] = peer;
    expect(() => checkHostCompatibility(pkg, '0.5.0-rc.2')).toThrow(/Unexpected range/);
    const source = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    source['dota2ai:release'].peerDependencies[name] += ' || *';
    expect(() => releaseManifest(source)).toThrow(/Unexpected range/);
  });

  it('rejects missing, broadened, malformed, stale or out-of-order ranges', () => {
    for (const extras of [[], ['0.5.0'], ['0.5.0-rc.3'], ['0.5.x'], ['*'], ['>=0.5.0-rc.2'],
      ['0.5.0-rc.2', '0.5.0-rc.2'], ['0.5.0-rc.3', '0.5.0-rc.2'], ['0.4.1', '0.5.0-rc.2']]) {
      expect(() => checkHostCompatibility(candidate(...extras), '0.5.0-rc.2')).toThrow();
    }
    for (const bad of ['*', engine.slice(1), engine + 'x', engine.replace('0.5.0-0', '0.6.0-0')]) {
      expect(() => checkHostCompatibility({ ...candidate(), engines: { dsh: bad } }, '0.4.0-rc.2')).toThrow();
    }
    expect(() => checkHostCompatibility(candidate(), '0.4.0-rc.1')).toThrow(/rollback/);
    expect(() => checkHostCompatibility(candidate(), 'latest')).toThrow(/Invalid/);
  });
});
