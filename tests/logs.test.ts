import { describe, expect, it } from 'vitest';
import { countToday, effectiveLogs } from '../src/lib/logs';
import type { ReviewLog } from '../src/db/types';

function log(id: string, patch: Partial<ReviewLog> = {}): ReviewLog {
  return {
    id, cardId: 'c1', senseId: 's1', wordId: 'w1', mode: 'en2ja', reviewedAt: 1, rating: 3, responseMs: 1,
    chosen: '', correct: true, wasNew: true, variant: 'standard', stateBefore: 0, stabilityAfter: 1,
    difficultyAfter: 1, scheduledDays: 0, updatedAt: 1, deleted: 0, ...patch,
  };
}

describe('effectiveLogs / countToday', () => {
  it('drops rows that were superseded by an amendment, so nothing is double counted', () => {
    const logs = [log('l1'), log('l2', { supersedes: 'l1', rating: 4 })];
    expect(effectiveLogs(logs).map((l) => l.id)).toEqual(['l2']);
    const c = countToday(logs);
    expect(c.answers).toBe(1);
    expect(c.newSenses).toBe(1);
  });
  it('counts new senses and unlocked modes separately, one per card', () => {
    const logs = [
      log('a', { cardId: 'c1', wordId: 'w1' }),
      log('b', { cardId: 'c1', wordId: 'w1', wasNew: false }), // 同じカードの 2 回目
      log('c', { cardId: 'c2', wordId: 'w2', mode: 'ja2en' }),
      log('d', { cardId: 'c3', wordId: 'w3', mode: 'cloze' }),
      log('e', { cardId: 'c4', wordId: 'w4', wasNew: false }),
    ];
    const c = countToday(logs);
    expect(c.newSenses).toBe(1);
    expect(c.unlocked).toBe(2);
    expect([...c.introducedWords]).toEqual(['w1']);
    expect(c.answers).toBe(5);
  });
});
