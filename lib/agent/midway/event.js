// Shared by the home link and preview tags. Keep the roster out of the initial browser bundle.
export const MIDWAY = {
  title: { en: 'Midway of Madness', zh: '迷乱奇境', ru: 'Балаган безумия', es: 'Circo de la Locura' },
  difficulty: { en: 'Puppet King', zh: '木偶王', ru: 'Король кукол', es: 'Rey Marioneta' },
  enter: { en: 'Open hub', zh: '进入专区', ru: 'Открыть', es: 'Entrar' },
  teaser: {
    en: '31 heroes by difficulty · Upgrades · Boss tactics · Q&A and reviews',
    zh: '31 位英雄难度与攻略 · 玩法加点 · 木偶王拆招 · 问答复盘',
    ru: '31 герой по сложности · Прокачка · Боссы · Вопросы и разборы',
    es: '31 héroes por dificultad · Mejoras · Jefes · Consultas y análisis',
  },
};
// Valve's December 3 event announcement. The old CDN URL redirects to a
// different origin. Serve the original file under the site's existing CSP.
export const CARNIVAL_ART = '/midway-22899be7.png';
