import { describe, expect, it } from 'vitest';
import { toRow } from '../src/lib/feedback';

describe('feedback row', () => {
  it('trims, caps lengths and turns blanks into null', () => {
    const r = toRow({ kind: 'bug', message: '  ' + 'あ'.repeat(3000), name: '  ', screen: 'study', context: 'x'.repeat(500) }, { skin: 'mono', userAgent: 'u'.repeat(999) });
    expect(r.message!.length).toBe(2000);
    expect(r.name).toBeNull();
    expect(r.context!.length).toBe(200);
    expect(r.user_agent!.length).toBe(300);
    expect(r.skin).toBe('mono');
    expect(r.kind).toBe('bug');
    expect(Object.keys(r).sort()).toEqual(['app_version', 'context', 'kind', 'message', 'name', 'screen', 'skin', 'user_agent']);
  });
});
