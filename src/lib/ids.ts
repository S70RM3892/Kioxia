/** ランダムな UUID v4 */
export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  // フォールバック（非セキュアコンテキスト等）
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  return formatUuid(b, 4);
}

/**
 * 名前から決定的に UUID 形式の ID を作る（暗号学的ではない）。
 * 複数端末が同じ組み込み単語・同じカードを独立に生成しても同じ ID になるので、
 * 将来の同期で重複レコードが生まれない。
 */
export function nameId(name: string): string {
  const out = new Uint8Array(16);
  const seeds = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b];
  for (let k = 0; k < 4; k++) {
    let h = seeds[k] >>> 0;
    const s = `${k}:${name}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    // 追加の撹拌
    h ^= h >>> 16;
    h = Math.imul(h, 0x7feb352d) >>> 0;
    h ^= h >>> 15;
    out[k * 4] = h >>> 24;
    out[k * 4 + 1] = (h >>> 16) & 0xff;
    out[k * 4 + 2] = (h >>> 8) & 0xff;
    out[k * 4 + 3] = h & 0xff;
  }
  return formatUuid(out, 5);
}

function formatUuid(b: Uint8Array, version: number): string {
  b[6] = (b[6] & 0x0f) | (version << 4);
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function cardId(senseId: string, mode: string): string {
  return nameId(`card:${senseId}:${mode}`);
}

export function builtinWordId(headword: string): string {
  return nameId(`builtin-word:${headword.toLowerCase()}`);
}

export function builtinSenseId(wordId: string, index: number): string {
  return nameId(`builtin-sense:${wordId}:${index}`);
}
