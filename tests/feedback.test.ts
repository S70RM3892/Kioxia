import { describe, expect, it } from 'vitest';
import { toRow } from '../src/lib/feedback';

describe('feedback row', () => {
  it('trims, caps lengths and turns blanks into null', () => {
    const r = toRow({ kind: 'bug', message: '  ' + 'あ'.repeat(3000), name: '  ', screen: 'study', context: 'x'.repeat(900) }, { skin: 'mono', userAgent: 'u'.repeat(999) });
    expect(r.message!.length).toBe(2000);
    expect(r.name).toBeNull();
    expect(r.context!.length).toBe(600);
    expect(r.user_agent!.length).toBe(300);
    expect(r.skin).toBe('mono');
    expect(r.kind).toBe('bug');
    expect(Object.keys(r).sort()).toEqual(['app_version', 'context', 'kind', 'message', 'name', 'screen', 'skin', 'user_agent']);
  });

  it('「選択肢がおかしい」は文章なしで送れる（ほかの種類は空のまま＝送れない）', () => {
    expect(toRow({ kind: 'choices', message: '  ' }).message).toBe('（選択肢がおかしい）');
    expect(toRow({ kind: 'choices', message: '2 と 3 が同じ意味' }).message).toBe('2 と 3 が同じ意味');
    expect(toRow({ kind: 'bug', message: '  ' }).message).toBe('');
  });
});
