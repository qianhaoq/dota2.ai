// The shared DSH updater keeps the original ranges and appends exact releases
// in ascending order. Never turn a tested release into a whole new range.
import assert from 'node:assert/strict';
import semver from 'semver';
import policy from '../../../.github/dsh-compat.json' with { type: 'json' };

const originalEngine = '>=0.2.1-rc.3 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0';
const originalPeer = '>=0.2.1-rc.3 <0.2.2 || >=0.2.2-0 <0.2.3 || >=0.2.3-0 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0';
const peers = ['dsh-llm', 'dsh-tools', 'dsh-typert-protocol'];
const supported = ['0.2.1-rc.3', '0.2.2-rc.5', '0.3.0-rc.1', '0.4.0-rc.1', '0.4.0-rc.2'];
const excluded = ['0.2.1-rc.2', '0.3.0-rc.0', '0.4.0-rc.0'];

export function checkHostCompatibility(manifest, baseline = policy.baseline) {
  assert.ok(typeof baseline === 'string' && semver.valid(baseline) === baseline, 'Invalid DSH baseline');
  assert.ok(semver.gte(baseline, supported.at(-1)), 'DSH baseline rollback');
  const engine = manifest.engines?.dsh;
  assert.ok(typeof engine === 'string' && engine.startsWith(originalEngine), 'Missing original DSH ranges');
  const extra = engine.slice(originalEngine.length).split(' || ').slice(1);
  let previous = supported.at(-1);
  for (const v of extra) {
    assert.equal(semver.valid(v), v, 'Only exact DSH releases are allowed');
    assert.ok(semver.gt(v, previous) && !semver.satisfies(v, originalEngine, { includePrerelease: true }),
      'DSH additions must be new, non-overlapping and increasing');
    previous = v;
  }
  if (extra.length || !semver.satisfies(baseline, originalEngine, { includePrerelease: true })) {
    assert.equal(extra.at(-1), baseline, 'DSH additions must end at the verified baseline');
  }
  const suffix = extra.map(v => ' || ' + v).join('');
  assert.equal(engine, originalEngine + suffix, 'Unexpected DSH engine range');
  for (const peer of peers) {
    assert.equal(manifest.peerDependencies?.['@deepseek-ai/' + peer], originalPeer + suffix, 'Unexpected range for ' + peer);
  }

  const accepted = new Set([...supported, ...extra, baseline]);
  const boundaries = ['0.5.0-rc.1', '0.5.0', '0.5.0-rc.2', ...extra.flatMap(v => [
    semver.inc(v, 'prerelease'), semver.inc(v, 'patch'), semver.inc(v, 'minor'),
  ])];
  const rejected = new Set([...excluded, ...boundaries.filter(v => !accepted.has(v))]);
  return { accepted, rejected };
}
