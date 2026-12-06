/**
 * 長文読解の本文データ（src/data/passages/*.txt）の読み込みと検証。
 * Node（Vitest）とブラウザの両方から使うので、外部への依存は持たない。
 *
 * 書式（1 ファイル 1 本）:
 *   # コメント
 *   id: p01                      … 記録に使う固定の識別子（変えない）
 *   title: 題名
 *   field: 分野
 *   level: 1 | 2 | 3             … 1 = 共テ、2 = 二次、3 = 最難関
 *
 *   > 原文の 1 文（そのまま）
 *   役割 | 英語のかたまり | 前から訳し下ろした日本語
 *   役割 | …                    … かたまりを空白 1 つでつなぐと「>」の原文と一致すること
 *   = 文全体の自然な日本語訳
 *
 *   --                           … 段落の区切り
 *
 *   ? T | 本文の内容に合う文 | 解説（1 行）
 *   ? F | 本文の内容に合わない文 | 解説（1 行）
 *
 * 役割は「そのかたまりに含まれる文の要素」を前から順に並べたもの（例: SVO、M、接sv）。
 *   S 主語 / V 動詞 / O 目的語 / C 補語 / M 修飾 / 接 接続（接続詞・関係詞の導入など）
 *   大文字は主節、小文字（s v o c m）は従属節・関係詞節・準動詞の中の要素。
 * 細かい文法用語には踏み込まず、「どれが文の骨格か」を見分けられれば十分という単純な体系。
 */

export type PassageLevel = 1 | 2 | 3;

export const PASSAGE_LEVEL_LABELS: Record<PassageLevel, string> = {
  1: '共テ',
  2: '二次',
  3: '最難関',
};

/** 役割の 1 文字ごとの意味 */
export const ROLE_NAMES: Record<string, string> = {
  S: '主語',
  V: '動詞',
  O: '目的語',
  C: '補語',
  M: '修飾',
  接: '接続',
  s: '主語',
  v: '動詞',
  o: '目的語',
  c: '補語',
  m: '修飾',
};

export interface Chunk {
  /** 役割（"SVO"・"接sv" など）。1 文字ずつが要素 */
  role: string;
  en: string;
  ja: string;
}

export interface PassageSentence {
  en: string;
  chunks: Chunk[];
  ja: string;
}

export interface Paragraph {
  sentences: PassageSentence[];
}

export interface QuizItem {
  /** 本文の内容に合うなら true */
  answer: boolean;
  statement: string;
  explanation: string;
}

export interface Passage {
  id: string;
  title: string;
  field: string;
  level: PassageLevel;
  paragraphs: Paragraph[];
  quiz: QuizItem[];
}

export interface PassageError {
  file: string;
  line: number;
  message: string;
}

/** 役割の文字列を要素に分ける（"接sv" → ["接", "s", "v"]） */
export function roleParts(role: string): string[] {
  return [...role];
}

/** 文を語（空白区切りのトークン）に分ける。句読点は語に付いたまま */
export function tokenize(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

/** 語数に数えるトークンか（ダッシュなど記号だけのものは数えない） */
export function isWordToken(t: string): boolean {
  return /[A-Za-z0-9]/.test(t);
}

export function countWords(text: string): number {
  return tokenize(text).filter(isWordToken).length;
}

export function passageSentences(p: Passage): PassageSentence[] {
  return p.paragraphs.flatMap((para) => para.sentences);
}

export function passageWordCount(p: Passage): number {
  return passageSentences(p).reduce((n, s) => n + countWords(s.en), 0);
}

/**
 * 模範の切れ目: 「i 番目の語の直後」を i（1 始まり、1〜語数-1）で表す。
 * 文末（最後の語の後）は含めない。
 */
export function chunkBoundaries(sentence: PassageSentence): number[] {
  const out: number[] = [];
  let pos = 0;
  sentence.chunks.forEach((c, i) => {
    pos += tokenize(c.en).length;
    if (i < sentence.chunks.length - 1) out.push(pos);
  });
  return out;
}

export function parsePassageFile(file: string, text: string, errors: PassageError[]): Passage | null {
  const p: Partial<Passage> & { paragraphs: Paragraph[]; quiz: QuizItem[] } = { paragraphs: [{ sentences: [] }], quiz: [] };
  let cur: (PassageSentence & { line: number }) | null = null;
  const lines = text.split(/\r?\n/);
  const closeSentence = () => {
    if (!cur) return;
    if (!cur.chunks.length) errors.push({ file, line: cur.line, message: 'かたまりがない' });
    if (!cur.ja) errors.push({ file, line: cur.line, message: '文全体の訳（= の行）がない' });
    const joined = cur.chunks.map((c) => c.en).join(' ');
    if (joined !== cur.en) errors.push({ file, line: cur.line, message: `かたまりをつなげても原文と一致しない:\n  原文: ${cur.en}\n  連結: ${joined}` });
    const { line: _l, ...s } = cur;
    p.paragraphs[p.paragraphs.length - 1].sentences.push(s);
    cur = null;
  };
  lines.forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    const err = (message: string) => errors.push({ file, line, message });
    const head = /^(id|title|field|level):\s*(.+)$/.exec(t);
    if (head) {
      const [, k, v] = head;
      if (k === 'level') {
        if (!['1', '2', '3'].includes(v)) err(`難度が不正: ${v}`);
        p.level = Number(v) as PassageLevel;
      } else p[k as 'id' | 'title' | 'field'] = v;
      return;
    }
    if (t.startsWith('>')) {
      closeSentence();
      cur = { en: t.slice(1).trim().replace(/\s+/g, ' '), chunks: [], ja: '', line };
      return;
    }
    if (t === '--') {
      closeSentence();
      if (p.paragraphs[p.paragraphs.length - 1].sentences.length) p.paragraphs.push({ sentences: [] });
      return;
    }
    if (t.startsWith('=')) {
      if (!cur) return err('= の前に > の文がない');
      cur.ja = t.slice(1).trim();
      closeSentence();
      return;
    }
    if (t.startsWith('?')) {
      closeSentence();
      const [ans = '', statement = '', explanation = ''] = t
        .slice(1)
        .split('|')
        .map((x) => x.trim());
      if (ans !== 'T' && ans !== 'F') err(`確認問題の答えは T か F: ${ans}`);
      if (!statement || !explanation) err('確認問題の文か解説が空');
      p.quiz.push({ answer: ans === 'T', statement, explanation });
      return;
    }
    // かたまりの行
    if (!cur) return err(`解釈できない行: ${t}`);
    const parts = t.split('|').map((x) => x.trim());
    if (parts.length !== 3) return err(`かたまりの行は「役割 | 英語 | 日本語」の 3 列: ${t}`);
    const [role, en, ja] = parts;
    if (!role || roleParts(role).some((r) => !(r in ROLE_NAMES))) err(`役割が不正: ${role}`);
    if (!en) err('かたまりの英語が空');
    if (!ja) err('かたまりの訳が空');
    cur.chunks.push({ role, en: en.replace(/\s+/g, ' '), ja });
  });
  closeSentence();
  if (!p.paragraphs[p.paragraphs.length - 1].sentences.length) p.paragraphs.pop();
  for (const k of ['id', 'title', 'field', 'level'] as const) if (p[k] === undefined) errors.push({ file, line: 0, message: `${k} がない` });
  if (!p.id || !p.title || !p.field || !p.level) return null;
  return p as Passage;
}
