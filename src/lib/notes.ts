/**
 * 単語の説明（語形の成り立ち・覚え方など。src/data/notes から作る notes.json）。
 * 核のイメージと同じく端末のデータベースには入れず、必要になったときに 1 度だけ読む（別チャンク）。
 */
import { useEffect, useState } from 'react';

/** 見出し（小文字）→ 説明 */
export type NoteMap = Record<string, string>;

let cache: NoteMap | null = null;
let pending: Promise<NoteMap> | null = null;

export function loadNotes(): Promise<NoteMap> {
  if (cache) return Promise.resolve(cache);
  pending ??= import('../data/notes.json').then((m) => (cache = m.default as unknown as NoteMap));
  return pending;
}

/** 表から引く（見出しの大文字小文字は区別しない） */
export function noteIn(notes: NoteMap | null, headword: string): string | undefined {
  if (!notes) return undefined;
  const v = notes[headword.trim().toLowerCase()];
  return typeof v === 'string' && v ? v : undefined;
}

/** 説明（まだ読み込んでいなければ undefined を返し、読み込みを始める） */
export function noteOf(headword: string): string | undefined {
  if (!cache) {
    void loadNotes();
    return undefined;
  }
  return noteIn(cache, headword);
}

/** 読み込み済みなら説明の表（まだなら null。読み込みを始める） */
export function useNotes(): NoteMap | null {
  const [notes, setNotes] = useState<NoteMap | null>(cache);
  useEffect(() => {
    if (notes) return;
    let alive = true;
    void loadNotes().then((n) => alive && setNotes(n));
    return () => {
      alive = false;
    };
  }, [notes]);
  return notes;
}
