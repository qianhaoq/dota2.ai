// Replaying a local match doesn't require a network stack. Resolve this
// sibling once per plugin instance, only when a caller actually needs it.
// Keep the same configured transport for every request including search.
export function lazyTransport(options) {
  const file = './proxyFetch.js';
  let pending = null;
  return async (input, init) => {
    if (!pending) {
      pending = import(file)
        .then(({ createProxyFetch }) => createProxyFetch(options))
        .catch((err) => {
          pending = null;
          throw err;
        });
    }
    const fetch = await pending;
    return fetch(input, init);
  };
}
