/**
 * A single game clock is a pointer supplied by the player, never a record.
 * undefined = no clock, null = don't guess (a comparison or a pre-game time).
 * Keep minute parsing out of the landing page's heavy replay dependencies.
 */
export function questionClock(question:string) {
  const text=question.normalize('NFKC')
    .replace(/(?:https?:\/\/|www\.)\S+/gi,' ')
    .replace(/(?:比分|战绩|人头比|сч[её]т|marcador|score|kda)\s*(?:是|为|was|is|:)?\s*\d+\s*:\s*\d+(?:\s*:\s*\d+)?/giu,' ')
    .replace(/(\d{1,3})\s*分\s*([0-5]?\d)\s*秒/g,(_,m,s)=>m+':'+s.padStart(2,'0'));
  const tokens=text.match(/(?<![a-zA-Z0-9_:/])[-−]?\d{1,4}:[0-5]\d(?:[.,]\d+)?(?![\d:])/g);
  if (!tokens) return undefined;
  const times=new Set(tokens.map(t=>t.replace(',','.')));
  if (times.size!==1) return null;
  const [clock]=times;
  if (/^[-−]/.test(clock)) return null;
  const [minutes,seconds]=clock.split(':').map(Number);
  return {time:minutes*60+seconds, fine:clock.includes('.'), clock};
}
