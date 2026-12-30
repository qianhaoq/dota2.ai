import { describe, expect, it } from 'vitest';
import { sameReplaySeat, splitReviewInput, takePerspective } from './reviewIntent';
import { detectSmartInput } from './useGameLookup';

describe('pasting a match and a question', () => {
  it.each([
    ['我玩兽王，最后一波来得及吼幻刺吗？', 'beastmaster', '最后一波来得及吼幻刺吗？'],
    ['我这把玩的是兽王 最后一波呢', 'beastmaster', '最后一波呢'],
    ['我是火枪 35:17 怎么死的？', 'sniper', '35:17 怎么死的？'],
    ['我是兽王这波该打谁？', 'beastmaster', '这波该打谁？'],
    ['I was Phantom Assassin why did we retreat?', 'phantom_assassin', 'why did we retreat?'],
    ['I’m Sven, TP or farm?', 'sven', 'TP or farm?'],
    ['Я играл за Снайпер, где ошибка?', 'sniper', 'где ошибка?'],
    ['Jugué con Phantom Assassin, ¿peleo?', 'phantom_assassin', '¿peleo?'],
  ])('matches a declared hero in %s', (text, hero, question) => {
    expect(takePerspective(text)).toEqual({ hero, question });
  });

  it.each(['我能不能吼幻刺？','对面兽王先手，怎么站？','我玩 1 号位','I played support with Sven', 'I was Svenish', 'PA jumped me', 'я против Свена', '¿Salvo a Sven?'])('keeps the whole question and waits for the player in %s', question => {
    expect(takePerspective(question)).toEqual({ question });
  });

  it('maps canonical names to replay seats without redirecting another hero’s request',()=>{
    expect(sameReplaySeat('queenofpain','queen_of_pain')).toBe(true);
    expect(sameReplaySeat('queen_of_pain','queen_of_pain')).toBe(true);
    expect(sameReplaySeat('queenofpain','templar_assassin')).toBe(false);
    expect(sameReplaySeat('queen-of-pain','queen_of_pain')).toBe(false);
    expect(sameReplaySeat('queenofpain',null)).toBe(false);
    const link='dota2.ai/r/12?hero=queen_of_pain&t=9&film=queen_of_pain';
    expect(splitReviewInput(link,'match')).toMatchObject({hero:'queenofpain',film:'queen_of_pain'});
  });

  it('brings a shared clock into the same review, giving precedence to explicit identity', () => {
    const link = 'www.dota2.ai/r/9100904020?hero=axe&t=1647.4&model=no&question=no';
    expect(splitReviewInput(link, 'match')).toEqual({ value: link, mode: 'match', hero: 'axe', time: 1647.4, question: '' });
    expect(splitReviewInput(link + ' 我是兽王，打谁？', 'match')).toEqual({ value: link, mode: 'match', hero: 'beastmaster', time: 1647.4, question: '打谁？' });
    expect(splitReviewInput('dota2.ai/r/12?t=0', 'match')).toHaveProperty('time', 0);
    expect(splitReviewInput(link+'&event=log%3Acast%3A1081', 'match')).toHaveProperty('event','log:cast:1081');
    expect(splitReviewInput(link+'&event=log%3Acast%3A1081&read_as=sven', 'match')).toHaveProperty('readAs','sven');
    expect(splitReviewInput(link+'&read_as=sven', 'match')).not.toHaveProperty('readAs');
    expect(splitReviewInput(link+'&event=log%3Acast%3A1081&read_as=unknown', 'match')).not.toHaveProperty('readAs');
    expect(splitReviewInput(link+'&frame=clock','match')).toHaveProperty('clockOnly',true);
    expect(splitReviewInput(link+'&film=phantom_assassin','match')).toHaveProperty('film','phantom_assassin');
    for (const u of [link+'&film=https://example.org',link+'&film=unknown','dota2.ai/r/12?hero=axe&film=axe']) {
      expect(splitReviewInput(u,'match')).not.toHaveProperty('film');
    }
    for (const url of [link+'&frame=private',link+'&frame=clock&event=log:cast:1','dota2.ai/r/12?frame=clock']) {
      expect(splitReviewInput(url,'match')).not.toHaveProperty('clockOnly');
    }
    for(const url of [link+'&event=private',link+'&event=log:cast:-1','dota2.ai/r/12?event=log:cast:1']) {
      expect(splitReviewInput(url,'match')).not.toHaveProperty('event');
    }
    expect(splitReviewInput('https://dota2.ai/r/12?t=1e3', 'match')).not.toHaveProperty('time');
    const other = 'https://opendota.com/matches/12?hero=axe&t=123';
    expect(splitReviewInput(other + ' here?', 'match')).toEqual({ value: other, mode: 'match', question: 'here?' });
  });

  it('recognizes labels but never turns a lookalike host into a valid link', () => {
    expect(splitReviewInput('比赛号：9100904020 我玩兽王', 'match')).toEqual({ value: '9100904020', mode: 'match', hero: 'beastmaster', question: '' });
    expect(splitReviewInput('好友码 1234 选两场看看', 'match')).toEqual({ value: '1234', mode: 'account', question: '选两场看看' });
    for (const value of ['matchopendota.com/matches/12', 'matchdota2.ai/r/12', 'dota2.ai.fake.test/r/12', 'file://dota2.ai/r/12', '000123 what?']) {
      const parsed = splitReviewInput(value, 'match');
      expect(detectSmartInput(parsed.value, parsed.mode)).toEqual({ kind: 'invalid' });
    }
  });
});
