// Midway of Madness PvE coach is optional for regular Dota 2 replay reviews and
// offline studies. Load the sibling once per plugin instance on first PvE use.
export function lazyMidway(options) {
  const file = './midway.js';
  let pending = null;
  return () => {
    if (!pending) {
      pending = import(file)
        .then(({ createDshMidway }) => createDshMidway(typeof options === 'function' ? options() : options))
        .catch((err) => {
          pending = null;
          throw err;
        });
    }
    return pending;
  };
}
