import { describe, expect, it } from 'vitest';
import { questionClock } from './questionClock';

describe('optional replay clue on the landing page',()=>{
  it('recognises one exact clock across scripts, including spoken Chinese',()=>{
    expect(questionClock('３１：０３．４ 那波')).toEqual({time:1863.4,fine:true,clock:'31:03.4'});
    expect(questionClock('31 分 3 秒那波')).toEqual({time:1863,fine:false,clock:'31:03'});
    expect(questionClock('¿Por qué a las 31:03,4?')?.time).toBe(1863.4);
    expect(questionClock('31:03 или 31:03?')?.time).toBe(1863);
    expect(questionClock('比分 3:26 但 31:03 这波能打吗')?.time).toBe(1863);
  });
  it('never picks a play on a comparison, a range or a pregame clock',()=>{
    for (const q of ['20:03–25:15','−0:10','-0:50','20分03秒和25:15','30:20-31:33']) {
      expect(questionClock(q)).toBeNull();
    }
  });
  it('ignores scores, incomplete clocks and timestamps inside links',()=>{
    for (const q of ['score: 19:34','比分是 3:26','1:20:30','300:60','1:200','第 25 分钟',
      'KDA 0:15:11','https://example.test/t=40:03','www.example.test/t=40:03']) {
      expect(questionClock(q)).toBeUndefined();
    }
  });
});
