import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { verifyDelivery } from '../../.github/scripts/dsh-release-meta.mjs';

const workflow = readFileSync('.github/workflows/dsh-release.yml', 'utf8');
const job = (name: string) => workflow.split(`\n  ${name}:\n`)[1]?.split(/\n  [\w-]+:\n/)[0] ?? '';

describe('DSH trusted publishing', () => {
  it('limits OIDC to the main environment and the exact artifact tested in this run', () => {
    const release = job('release');
    const publisher = job('publish-npm');
    expect(workflow).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/);
    expect(workflow.match(/id-token: write/g)).toHaveLength(1);
    expect(publisher).toContain("needs.release.outputs.published == 'true' && github.ref == 'refs/heads/main'");
    expect(publisher).toContain('environment: dsh-npm');
    expect(publisher).toContain('id-token: write');
    expect(publisher).not.toMatch(/secrets\.|contents: write|npm (?:ci|install)|run-id:/);
    expect(release).toContain('artifact: ${{ steps.upload.outputs.artifact-id }}');
    expect(publisher).toContain('artifact-ids: ${{ needs.release.outputs.artifact }}');
    expect(publisher).toContain('DIGEST: ${{ needs.release.outputs.digest }}');
    expect(publisher).toMatch(/sha256sum "\$tarball_path".*= "\$DIGEST"[\s\S]+npm publish/);
    expect(publisher).toContain('.name == "@qianhaoq/dsh-dota2ai" and .version == $v and .scripts == null');
    expect(workflow.match(/\bnpm publish "\$/g)).toHaveLength(1);
    expect(publisher).toContain('--provenance --ignore-scripts');
    expect(publisher).toContain('verify-delivery');
    expect(publisher).not.toContain('npmmirror');
    expect(job('sync-mirror')).toMatch(/needs: publish-npm[\s\S]*permissions: \{\}[\s\S]*registry\.npmmirror\.com/);
    expect(job('release-alert')).toContain("needs.sync-mirror.result == 'success'");
    expect(job('release-alert')).toContain("needs.publish-npm.result == 'success'");
  });

  it('routes tags to main without authorizing a tag checkout to publish', () => {
    const relay = job('relay-tag');
    expect(workflow).toContain("github.ref_type == 'tag' || (github.event_name == 'workflow_dispatch' && !inputs.publish)");
    expect(workflow).toContain("format('dsh-preview-{0}', github.run_id) || 'dsh-release'");
    expect(relay).toContain('--ref main');
    expect(relay).not.toMatch(/checkout|secrets\.|id-token:/);
    expect(job('release')).toContain('git rev-parse --verify "refs/tags/$RELEASE_TAG^{commit}")" = "$(git rev-parse HEAD)"');
    expect(job('release')).toContain("inputs.publish && github.ref != 'refs/heads/main'");
    expect(job('release-alert')).toContain("needs.relay-tag.result == 'failure'");
  });
});

describe('DSH registry readback', () => {
  const archive = Buffer.from('tested bytes');
  const name = '@qianhaoq/dsh-dota2ai';
  const version = '0.2.123';
  const index = 'https://registry.npmjs.org/@qianhaoq%2fdsh-dota2ai';
  const tarball = `https://registry.npmjs.org/${name}/-/dsh-dota2ai-${version}.tgz`;
  const integrity = 'sha512-' + createHash('sha512').update(archive).digest('base64');
  const manifest = { name, version, dist: { tarball, integrity } };
  const data = { 'dist-tags': { latest: version }, versions: { [version]: manifest } };
  const read = (url: unknown) => {
    if (url === index) return Response.json(data);
    if (url === index + '/' + version || url === index + '/latest') return Response.json(manifest);
    if (url === tarball) return new Response('tested bytes');
    throw new Error('Unexpected URL');
  };

  it('waits for the index used by DSH and the downloadable archive without another publish', async () => {
    let indexReads = 0;
    let downloads = 0;
    const request = vi.fn(async (url: unknown) => {
      if (url === index && ++indexReads === 1) return Response.json({ 'dist-tags': { latest: '0.0.0-stage' } });
      if (url === tarball && ++downloads === 1) return new Response(null, { status: 404 });
      return read(url);
    });
    const wait = vi.fn(async () => {});
    expect(await verifyDelivery(version, archive, { request, wait, attempts: 3 })).toEqual({ name, version, integrity });
    expect(wait).toHaveBeenCalledTimes(2);
    expect(downloads).toBe(2);
  });

  it('rejects a wrong identity, a substituted URL, altered bytes or a stalled registry', async () => {
    for (const bad of [{ ...manifest, name: 'other' }, { ...manifest, dist: { tarball: 'https://other.invalid/', integrity } }]) {
      const request = async (url: unknown) => url === index + '/latest' ? Response.json(bad) : read(url);
      await expect(verifyDelivery(version, archive, { request, attempts: 1 })).rejects.toThrow(/identity/);
    }
    const request = async (url: unknown) => url === tarball ? new Response('changed') : read(url);
    await expect(verifyDelivery(version, archive, { request, attempts: 1 })).rejects.toThrow(/archive/);
    const unavailable = async () => new Response(null, { status: 404 });
    await expect(verifyDelivery(version, archive, { request: unavailable, attempts: 1 })).rejects.toThrow(/404/);
    await expect(verifyDelivery('latest', archive, { request, attempts: 1 })).rejects.toThrow(/version/);
  });
});
