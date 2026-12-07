/**
 * 核のイメージ（多義語を 1 つの概念として捉えるための補助データ）。
 * 端末のデータベースには入れず、必要になったときに 1 度だけ読む（別チャンク）。
 */
import { useEffect, useState } from 'react';
import type { CoreEntry } from '../data/parse';
import type { Sense, Word } from '../db/types';

export type { CoreEntry };
export type CoreMap = Record<string, CoreEntry>;

let cache: CoreMap | null = null;
let pending: Promise<CoreMap> | null = null;

export function loadCores(): Promise<CoreMap> {
  if (cache) return Promise.resolve(cache);
  pending ??= import('../data/cores.json').then((m) => (cache = m.default as unknown as CoreMap));
  return pending;
}

/** 読み込み済みなら核の表（まだなら null。読み込みを始める） */
export function useCores(): CoreMap | null {
  const [cores, setCores] = useState<CoreMap | null>(cache);
  useEffect(() => {
    if (cores) return;
    let alive = true;
    void loadCores().then((c) => alive && setCores(c));
    return () => {
      alive = false;
    };
  }, [cores]);
  return cores;
}

/**
 * その単語に使える核（組み込み語で、語義の数がデータと合っているときだけ）。
 * ユーザーが語義を編集・追加した語は道筋がずれるので出さない。
 */
export function coreFor(cores: CoreMap | null, word: Pick<Word, 'headword' | 'source' | 'userEdited'>, senses: Pick<Sense, 'id'>[]): CoreEntry | null {
  if (!cores || word.source !== 'builtin' || word.userEdited) return null;
  const e = cores[word.headword];
  return e && e.branches.length === senses.length ? e : null;
}
