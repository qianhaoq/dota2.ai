// The release workflow updates this fallback and all five READMEs together.
// packages/dsh/package.json is the version floor, not the published version.
export const DSH_PACKAGE_NAME = '@qianhaoq/dsh-dota2ai';
export const DSH_PLUGIN_VERSION = '0.2.316';

export function stableDshVersion(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,14})(?:\.(?:0|[1-9]\d{0,14})){2}$/.test(value);
}

export function newerDshVersion(candidate, current) {
  return stableDshVersion(candidate) && candidate.localeCompare(current, 'en', { numeric: true }) > 0;
}

// npm can advertise a staged version or serve metadata before the archive.
// Use fixed registry URLs only. Never forward browser headers or follow dist URLs.
export async function publishedDshVersion(fetchImpl = fetch) {
  const options = { redirect: 'error', signal: AbortSignal.timeout(5000), cache: 'no-store' };
  const registry = 'https://registry.npmjs.org/';
  const meta = await fetchImpl(registry + DSH_PACKAGE_NAME.replace('/', '%2f') + '/latest', options);
  if (!meta.ok) throw new Error(`npm metadata HTTP ${meta.status}`);
  const { name, version } = await meta.json();
  if (name !== DSH_PACKAGE_NAME || !stableDshVersion(version)) throw new Error('Invalid DSH release metadata');
  const archive = await fetchImpl(`${registry}${name}/-/dsh-dota2ai-${version}.tgz`, { ...options, method: 'HEAD' });
  if (!archive.ok) throw new Error(`npm archive HTTP ${archive.status}`);
  return version;
}

// Coalesce requests across visitors and keep the last good pin on errors or stale CDN responses.
export function createDshVersionReader(read = publishedDshVersion, now = Date.now) {
  let current = DSH_PLUGIN_VERSION;
  let expires = 0;
  let pending;
  return async () => {
    if (now() >= expires && !pending) {
      pending = read().then(version => {
        if (newerDshVersion(version, current)) current = version;
        expires = now() + 5 * 60_000;
      }).catch(() => { expires = now() + 30_000; }).finally(() => { pending = null; });
    }
    await pending;
    return current;
  };
}
