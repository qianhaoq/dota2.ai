import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DSH_PACKAGE_NAME, DSH_PLUGIN_VERSION, createDshVersionReader, newerDshVersion, publishedDshVersion,
} from '../../lib/dshRelease.js';
import { PIN_FILES, renderCommandPins, syncCommandPins } from '../../packages/dsh/scripts/commandPins.mjs';
import { bumpPatch, hasBundledChanges, releaseChangesSinceTag } from '../../.github/scripts/dsh-release-meta.mjs';

const next = bumpPatch(DSH_PLUGIN_VERSION);

describe('DSH published version', () => {
  it('only promotes an exact stable version with a downloadable archive at the fixed registry', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ name: DSH_PACKAGE_NAME, version: next, dist: { tarball: 'https://example.org' } }))
      .mockResolvedValueOnce(new Response());
    expect(await publishedDshVersion(fetcher)).toBe(next);
    expect(fetcher.mock.calls[1]).toEqual([
      `https://registry.npmjs.org/${DSH_PACKAGE_NAME}/-/dsh-dota2ai-${next}.tgz`,
      expect.objectContaining({ method: 'HEAD', redirect: 'error' }),
    ]);
    const missing = vi.fn()
      .mockResolvedValueOnce(Response.json({ name: DSH_PACKAGE_NAME, version: next }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(publishedDshVersion(missing)).rejects.toThrow(/archive HTTP 404/);
    for (const version of ['0.0.0-stage.1', '1.2.3-rc.4', '01.2.3', '1.2.3 && echo bad', null, ['9.9.9']]) {
      const invalid = vi.fn(async () => Response.json({ name: DSH_PACKAGE_NAME, version }));
      await expect(publishedDshVersion(invalid)).rejects.toThrow(/metadata/);
      expect(invalid).toHaveBeenCalledTimes(1);
      expect(newerDshVersion(version, DSH_PLUGIN_VERSION)).toBe(false);
    }
    expect(newerDshVersion('0.10.1', '0.9.99')).toBe(true);
  });

  it('coalesces requests and keeps a working pin across outages, retries and stale registry responses', async () => {
    let now = 0;
    const lookup = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(next)
      .mockResolvedValueOnce(DSH_PLUGIN_VERSION).mockRejectedValueOnce(new Error('offline'));
    const read = createDshVersionReader(lookup, () => now);
    expect(await Promise.all([read(), read()])).toEqual([DSH_PLUGIN_VERSION, DSH_PLUGIN_VERSION]);
    expect(lookup).toHaveBeenCalledTimes(1);
    now += 30_000;
    expect(await read()).toBe(next);
    expect(await read()).toBe(next);
    expect(lookup).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 2; i++) {
      now += 300_000;
      expect(await read()).toBe(next);
    }
    expect(lookup).toHaveBeenCalledTimes(4);
  });
});

describe('post-publish DSH command sync', () => {
  it('checks the archive, advances every pin together, and skips only the generated changes on a later release', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-pins-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    const commit = () => { git('add', '.'); git('commit', '-qm', 'test'); };
    const tag = `dsh-v${next}`;
    try {
      git('init', '-q');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test');
      for (const file of PIN_FILES) {
        mkdirSync(dirname(join(cwd, file)), { recursive: true });
        writeFileSync(join(cwd, file), readFileSync(file));
      }
      commit();
      git('tag', tag);
      const read = vi.fn().mockRejectedValueOnce(new Error('CDN pending'))
        .mockResolvedValueOnce(DSH_PLUGIN_VERSION).mockResolvedValueOnce(next);
      const wait = vi.fn(async () => {});
      expect(await syncCommandPins(next, { cwd, read, wait })).toBe(true);
      expect(wait).toHaveBeenCalledTimes(2);
      expect(git('diff', '--name-only').trim().split('\n').sort()).toEqual([...PIN_FILES].sort());
      for (const file of PIN_FILES) {
        const updated = readFileSync(join(cwd, file), 'utf8');
        expect(updated).toContain(next);
        expect(renderCommandPins(file, updated, next)).toBe(updated);
        expect(renderCommandPins(file, updated, DSH_PLUGIN_VERSION)).toBe(readFileSync(file, 'utf8'));
      }
      commit();
      expect(hasBundledChanges(releaseChangesSinceTag(tag, cwd))).toBe(false);
      for (const file of ['packages/dsh/README.md', 'lib/dshRelease.js']) {
        writeFileSync(join(cwd, file), '\nReal change\n', { flag: 'a' });
      }
      commit();
      expect(releaseChangesSinceTag(tag, cwd)).toEqual(expect.arrayContaining(['packages/dsh/README.md', 'lib/dshRelease.js']));
      expect(hasBundledChanges(releaseChangesSinceTag(tag, cwd))).toBe(true);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('does not write on a repeat, an older release, a staged version, an overtaken run, or a failed probe', async () => {
    const read = vi.fn(async () => bumpPatch(next));
    const wait = vi.fn(async () => {});
    const cwd = join(tmpdir(), 'no-checkout-required');
    for (const version of [DSH_PLUGIN_VERSION, '0.0.1', '0.0.0-stage.1', next]) {
      expect(await syncCommandPins(version, { cwd, read, wait })).toBe(false);
    }
    expect(read).toHaveBeenCalledTimes(1);
    await expect(syncCommandPins(next, { cwd, read: async () => DSH_PLUGIN_VERSION, wait })).rejects.toThrow(/not served/);
    expect(() => renderCommandPins('README.md', 'no spec', next)).toThrow(/Missing DSH command pin/);
  });

  it('requires a bundled diff on all three automatic paths and writes via a gated PR only after publish', () => {
    const yaml = readFileSync('.github/workflows/dsh-release.yml', 'utf8');
    expect(yaml).toContain('elif [ "${EVENT_NAME}" = "workflow_run" ] || [ "${EVENT_NAME}" = "push" ] || [ "${EVENT_NAME}" = "repository_dispatch" ]; then\n            meta_args+=(--require-bundled-changes)');
    expect(yaml).toContain("needs: release\n    if: needs.release.outputs.published == 'true'");
    expect(yaml).toContain("sync-commands:\n    needs: [release, publish-npm]\n    if: needs.release.outputs.published == 'true' && needs.publish-npm.result == 'success'");
    expect(yaml).toContain('node packages/dsh/scripts/commandPins.mjs "$VERSION"');
    expect(yaml).toContain('gh pr create --base main --head "$BRANCH"');
    expect(yaml).toContain('gh pr edit "$pr"');
  });
});
