// Shared by the home link and preview tags. Keep the roster out of the initial browser bundle.
export const MIDWAY = {
  title: { en: 'Midway of Madness', zh: '迷乱奇境', ru: 'Балаган безумия', es: 'Circo de la Locura' },
  difficulty: { en: 'Puppet King', zh: '木偶王', ru: 'Король кукол', es: 'Rey Marioneta' },
  enter: { en: 'Open hub', zh: '进入专区', ru: 'Открыть', es: 'Entrar' },
  teaser: {
    en: '31 hero guides · Souvenir picks · Q&A and run reviews',
    zh: '31 位英雄通关攻略 · 纪念品选择 · 问答与复盘',
    ru: 'Гайды по 31 герою · Выбор сувениров · Вопросы и разборы',
    es: 'Guías para 31 héroes · Recuerdos · Consultas y análisis',
  },
};
// Valve's December 3 event announcement. The old CDN URL redirects to a
// different origin. Serve the original file under the site's existing CSP.
export const CARNIVAL_ART = '/midway-22899be7.png';
