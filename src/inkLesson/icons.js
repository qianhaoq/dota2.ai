const ico = (name, size = 18) =>
  '<svg width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
  {
    left: 'M20 12H4m7-7-7 7 7 7',
    right: 'M4 12h16m-7-7 7 7-7 7',
    trend: 'M2 18 8 9l5 4 8-9m-5 0h5v5',
    pin: 'M5 12h14m-7 7V5',
    play: 'M6 4v16l13-8z',
    text: 'M5 5h14M5 12h14M5 19h10',
    info: 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M12 11v5m0-9v.1',
    compare: 'M3 8h17l-4-4m5 12H4l4 4',
    motion: 'M2 12h4l3-8 5 16 3-8h5',
    list: 'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
    map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3Zm6-3v15m6-12v15',
  }[name] +
  '"/></svg>';
const stamp =
  '<svg width="32" height="34" viewBox="0 0 38 38" aria-hidden="true"><path fill-rule="evenodd" d="M3 2 15 1 34 2 36 10 35 34 24 36 3 35 2 28 1 5ZM6 7 12 6 31 27 30 32 25 32 6 12ZM17 7 30 6 29 18ZM7 20 17 30 6 31Z"/></svg>';

export { ico, stamp };
