try {
  if (window.localStorage.getItem('dota2ai.theme') === 'dark') {
    document.documentElement.dataset.theme = 'dark';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#0b0e14');
  }
} catch (_e) {
  /* ignore storage restrictions */
}
