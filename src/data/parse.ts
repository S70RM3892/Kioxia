/**
 * 組み込み単語データ（src/data/words/*.txt）の読み込みと検証。
 * Node（型の除去で直接実行）と Vitest の両方から使うので、値の import は拡張子付きで書く。
 *
 * 書式:
 *   # コメント
 *   @ 見出し | 品詞 | 頻度順位 | タグ(カンマ区切り・任意) | 発音(任意)
 *   - 品詞(単語と同じなら空) | 意味 | 語法(任意) | 英語例文({{ }} で対象を囲む) | 例文の訳 [| basic または late]
 *
 * タグには CEFR レベル（A1〜C2）をちょうど 1 つ含める（Word.level になる）。
 * 6 列目の basic は「高校 1 年生なら誰でも知っている語義」（still の「まだ」など）。
 * basic の語義は出題しない（カードを作らない）が、解答後の全語義表示には参考として出す。
 * 6 列目の late は「入試で問われにくい語義」（well の「井戸」など）。出題はするが、ほかの語義を一巡した後に回す。
 */
import { CEFR_LEVELS, type CefrLevel, type PartOfSpeech } from '../db/types.ts';
import { meaningsOverlap } from '../lib/distractors.ts';

export interface DataSense {
  pos?: PartOfSpeech;
  meaning: string;
  usage?: string;
  exampleEn: string;
  exampleJa: string;
  basic?: true;
  late?: true;
  // 回答方式の補助データ（src/data/extras/）
  core?: string[];
  contrast?: string[];
  paraphrase?: string[];
  misuse?: string;
  emoji?: string;
  moreExamples?: { en: string; ja: string }[];
}

export interface DataWord {
  headword: string;
  pos: PartOfSpeech;
  level: CefrLevel;
  rank: number;
  tags?: string[];
  pronunciation?: string;
  senses: DataSense[];
}

export interface DataError {
  file: string;
  line: number;
  message: string;
}

const POS: PartOfSpeech[] = ['noun', 'verb', 'adjective', 'adverb', 'preposition', 'conjunction', 'phrase', 'other'];

export interface ParsedWord extends DataWord {
  file: string;
  line: number;
  senseLines: number[];
}

export function parseDataFile(file: string, text: string, errors: DataError[]): ParsedWord[] {
  const words: ParsedWord[] = [];
  let cur: ParsedWord | null = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    const err = (message: string) => errors.push({ file, line, message });
    if (t.startsWith('@')) {
      const [headword = '', pos = '', rank = '', tags = '', pron = ''] = t
        .slice(1)
        .split('|')
        .map((x) => x.trim());
      if (!POS.includes(pos as PartOfSpeech)) err(`品詞が不正: ${pos}`);
      if (!/^\d+$/.test(rank)) err(`頻度順位が不正: ${rank}`);
      const allTags = tags ? tags.split(',').map((x) => x.trim()).filter(Boolean) : [];
      const levels = allTags.filter((x) => (CEFR_LEVELS as string[]).includes(x));
      if (levels.length !== 1) err(`タグに CEFR レベル（A1〜C2）がちょうど 1 つ必要 (${levels.length} 個)`);
      const rest = allTags.filter((x) => !(CEFR_LEVELS as string[]).includes(x));
      cur = {
        headword,
        pos: pos as PartOfSpeech,
        level: (levels[0] ?? 'B1') as CefrLevel,
        rank: Number(rank),
        tags: rest.length ? rest : undefined,
        pronunciation: pron || undefined,
        senses: [],
        file,
        line,
        senseLines: [],
      };
      if (!headword) err('見出しが空');
      words.push(cur);
      return;
    }
    if (t.startsWith('-')) {
      if (!cur) return err('見出しより前に語義がある');
      const parts = t.slice(1).split('|').map((x) => x.trim());
      if (parts.length !== 5 && parts.length !== 6) return err(`語義の列数が 5（または 6）ではない (${parts.length})`);
      const [pos, meaning, usage, exampleEn, exampleJa, flag] = parts;
      if (pos && !POS.includes(pos as PartOfSpeech)) err(`品詞が不正: ${pos}`);
      if (parts.length === 6 && flag !== 'basic' && flag !== 'late') err(`6 列目は basic または late のみ: ${flag}`);
      const sense: DataSense = {
        pos: pos && pos !== cur.pos ? (pos as PartOfSpeech) : undefined,
        meaning,
        usage: usage || undefined,
        exampleEn,
        exampleJa,
      };
      if (flag === 'basic') sense.basic = true;
      if (flag === 'late') sense.late = true;
      cur.senses.push(sense);
      cur.senseLines.push(line);
      return;
    }
    err(`解釈できない行: ${t.slice(0, 40)}`);
  });
  return words;
}

/** 不規則変化（例文の対象範囲が見出し語の活用形かを判定するため） */
export const IRREGULAR: Record<string, string[]> = {
  be: ['am', 'is', 'are', 'was', 'were', 'been', 'being'],
  weep: ['wept'],
  dwell: ['dwelt'],
  interweave: ['interwove', 'interwoven'],
  bear: ['bore', 'borne', 'born'],
  become: ['became'],
  begin: ['began', 'begun'],
  bring: ['brought'],
  build: ['built'],
  buy: ['bought'],
  catch: ['caught'],
  choose: ['chose', 'chosen'],
  come: ['came'],
  deal: ['dealt'],
  do: ['did', 'done', 'does'],
  draw: ['drew', 'drawn'],
  drive: ['drove', 'driven'],
  fall: ['fell', 'fallen'],
  feel: ['felt'],
  find: ['found'],
  forgive: ['forgave', 'forgiven'],
  get: ['got', 'gotten'],
  give: ['gave', 'given'],
  go: ['went', 'gone', 'goes'],
  grow: ['grew', 'grown'],
  hang: ['hung'],
  have: ['had', 'has'],
  hold: ['held'],
  keep: ['kept'],
  lay: ['laid'],
  lead: ['led'],
  leave: ['left'],
  lend: ['lent'],
  lie: ['lay', 'lain', 'lying'],
  lose: ['lost'],
  make: ['made'],
  mean: ['meant'],
  meet: ['met'],
  overcome: ['overcame'],
  pay: ['paid'],
  ring: ['rang', 'rung'],
  rise: ['rose', 'risen'],
  run: ['ran'],
  say: ['said'],
  see: ['saw', 'seen'],
  seek: ['sought'],
  sell: ['sold'],
  send: ['sent'],
  shake: ['shook', 'shaken'],
  shed: ['shed'],
  shoot: ['shot'],
  sit: ['sat'],
  speak: ['spoke', 'spoken'],
  spend: ['spent'],
  stand: ['stood'],
  strike: ['struck'],
  take: ['took', 'taken'],
  teach: ['taught'],
  tell: ['told'],
  think: ['thought'],
  throw: ['threw', 'thrown'],
  understand: ['understood'],
  undergo: ['underwent', 'undergone'],
  wear: ['wore', 'worn'],
  win: ['won'],
  withdraw: ['withdrew', 'withdrawn'],
  write: ['wrote', 'written'],
  stick: ['stuck'],
  arise: ['arose', 'arisen'],
  bend: ['bent'],
  bind: ['bound'],
  break: ['broke', 'broken'],
  breed: ['bred'],
  cling: ['clung'],
  dig: ['dug'],
  feed: ['fed'],
  fight: ['fought'],
  flee: ['fled'],
  fly: ['flew', 'flown'],
  forbid: ['forbade', 'forbidden'],
  forget: ['forgot', 'forgotten'],
  hear: ['heard'],
  hide: ['hid', 'hidden'],
  light: ['lit'],
  mislead: ['misled'],
  ride: ['rode', 'ridden'],
  shine: ['shone'],
  sink: ['sank', 'sunk'],
  steal: ['stole', 'stolen'],
  swear: ['swore', 'sworn'],
  tear: ['tore', 'torn'],
  uphold: ['upheld'],
  wake: ['woke', 'woken'],
  withhold: ['withheld'],
  foresee: ['foresaw', 'foreseen'],
  kneel: ['knelt'],
  outshine: ['outshone'],
  overtake: ['overtook', 'overtaken'],
  shrink: ['shrank', 'shrunk'],
  spin: ['spun'],
  stink: ['stank', 'stunk'],
  stride: ['strode', 'stridden'],
  sweep: ['swept'],
  swing: ['swung'],
  weave: ['wove', 'woven'],
  foot: ['feet'],
  housewife: ['housewives'],
  phenomenon: ['phenomena'],
  criterion: ['criteria'],
  analysis: ['analyses'],
  calf: ['calves'],
  nucleus: ['nuclei'],
  craftsman: ['craftsmen'],
  // 「used to」の疑問・否定（Did you use to ...?）
  used: ['use'],
  freshman: ['freshmen'],
  loaf: ['loaves'],
  dive: ['dove', 'dived'],
  workman: ['workmen'],
  neurosis: ['neuroses'],
  outdo: ['outdid', 'outdone', 'outdoes'],
  ox: ['oxen'],
  strive: ['strove', 'striven'],
  tread: ['trod', 'trodden'],
  is: ['was', 'are', 'were', 'am', 'be', 'been'],
  it: [],
};

/** 見出しの中で、例文に現れなくてよいプレースホルダ */
const PLACEHOLDERS = new Set(['a', 'b', "one's", 'oneself', '~', '～', 'do', 'doing', 'sb', 'sth', '...', '…']);

export function headwordTokens(headword: string): string[] {
  return headword
    .toLowerCase()
    .replace(/[()（）]/g, ' ')
    .split(/[\s-]+/) // 例文側もハイフンで区切るので揃える（father-in-law など）
    .filter((t) => t && !PLACEHOLDERS.has(t));
}

/** 接頭辞つきの不規則動詞（rewrite → rewrote、misunderstand → misunderstood、overthrow → overthrew） */
const VERB_PREFIXES = ['re', 'mis', 'over', 'under', 'out', 'up', 'with', 'fore', 'be'];
function irregularForms(token: string): string[] {
  if (IRREGULAR[token]) return IRREGULAR[token];
  for (const p of VERB_PREFIXES) {
    const base = token.startsWith(p) ? token.slice(p.length) : '';
    if (base.length >= 3 && IRREGULAR[base]) return IRREGULAR[base].map((f) => p + f);
  }
  return [];
}

function tokenForms(token: string): (w: string) => boolean {
  const irregular = irregularForms(token);
  let stem = token;
  if (stem.length > 3 && /[ey]$/.test(stem)) stem = stem.slice(0, -1);
  // 子音字の重複（plan → planned, refer → referred）
  return (w: string) =>
    w === token ||
    irregular.includes(w) ||
    w === token + 's' ||
    w === token + 'es' ||
    // 複数形の見出し（human rights）は単数形でもよい（a human right）
    (token.length > 3 && /[^s]s$/.test(token) && w === token.slice(0, -1)) ||
    (stem.length >= 3 && w.startsWith(stem) && w.length - stem.length <= 5) ||
    (token.length >= 3 && w.startsWith(token + token.slice(-1)));
}

/** 例文の {{ }} の範囲に見出し語（の活用形）が含まれるか。熟語は全構成語が順に含まれること。 */
export function spanHasHeadword(span: string, headword: string): boolean {
  const words = span
    .toLowerCase()
    .replace(/[^a-z'\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean);
  // 綴りの揺れ（wornout ↔ worn-out / worn out）: 空白とハイフンを除いて一致すればよい
  const compact = (x: string) => x.toLowerCase().replace(/[\s-]+/g, '');
  if (compact(span) === compact(headword)) return true;
  const tokens = headwordTokens(headword);
  if (tokens.length === 0) return false;
  let from = 0;
  for (const t of tokens) {
    const match = tokenForms(t);
    const idx = words.findIndex((w, i) => i >= from && match(w));
    if (idx < 0) return false;
    from = idx + 1;
  }
  return true;
}

const MARK = /\{\{(.+?)\}\}/g;

export function validateWords(words: ParsedWord[]): DataError[] {
  const errors: DataError[] = [];
  const seen = new Map<string, ParsedWord>();
  for (const w of words) {
    const key = w.headword.toLowerCase();
    const dup = seen.get(key);
    if (dup) errors.push({ file: w.file, line: w.line, message: `見出しの重複: ${w.headword}（${dup.file}:${dup.line}）` });
    seen.set(key, w);
    if (w.senses.length === 0) errors.push({ file: w.file, line: w.line, message: `${w.headword}: 語義がない` });
    w.senses.forEach((s, i) => {
      const line = w.senseLines[i];
      const err = (message: string) => errors.push({ file: w.file, line, message: `${w.headword}: ${message}` });
      if (!s.meaning) err('意味が空');
      if (!s.exampleJa) err('訳が空');
      const marks = [...s.exampleEn.matchAll(MARK)];
      if (marks.length !== 1) err(`例文の {{ }} が ${marks.length} 個`);
      else if (!spanHasHeadword(marks[0][1], w.headword)) err(`{{${marks[0][1]}}} に見出し語の形が含まれない`);
      if (/[{}]/.test(s.exampleEn.replace(MARK, ''))) err('例文の括弧 { } が不正');
      if (/[a-zA-Z]{4,}/.test(s.meaning) && !/[（(]/.test(s.meaning)) err('意味に英語が混ざっている');
      for (let j = 0; j < i; j++) {
        if (meaningsOverlap(s.meaning, w.senses[j].meaning)) err(`語義 ${j + 1} と ${i + 1} の意味が重なる`);
      }
    });
  }
  return errors;
}

export function toSeedWords(words: ParsedWord[]): DataWord[] {
  return words.map(({ file: _f, line: _l, senseLines: _s, ...w }) => {
    const out: DataWord = { headword: w.headword, pos: w.pos, level: w.level, rank: w.rank, senses: w.senses };
    if (w.tags?.length) out.tags = w.tags;
    if (w.pronunciation) out.pronunciation = w.pronunciation;
    out.senses = w.senses.map((s) => {
      const o: DataSense = { meaning: s.meaning, exampleEn: s.exampleEn, exampleJa: s.exampleJa };
      if (s.pos) o.pos = s.pos;
      if (s.usage) o.usage = s.usage;
      if (s.basic) o.basic = true;
      if (s.late) o.late = true;
      if (s.core?.length) o.core = s.core;
      if (s.contrast?.length) o.contrast = s.contrast;
      if (s.paraphrase?.length) o.paraphrase = s.paraphrase;
      if (s.misuse) o.misuse = s.misuse;
      if (s.emoji) o.emoji = s.emoji;
      if (s.moreExamples?.length) o.moreExamples = s.moreExamples;
      return o;
    });
    return out;
  });
}

// ---------------- 回答方式の補助データ（src/data/extras/NN-name.txt） ----------------
/*
 * 単語ファイルと同じ名前・同じ語順・同じ語義順:
 *   @ 見出し
 *   - 核 | 対 | やさしい英語の言い換え | 誤用の例文({{ }} で対象を囲む) | 絵文字(任意)
 * 核は 1〜3 通り（「・」区切り、各 1〜3 文字）、対は 1〜2 通り（「・」区切り）、言い換えは 1〜2 通り（「 / 」区切り）。
 * 空欄の項目はその方式に使わない（ほかの方式に回る）。
 */
export interface ExtraSense {
  core: string[];
  contrast: string[];
  paraphrase: string[];
  misuse?: string;
  emoji?: string;
  line: number;
}
export interface ExtraWord {
  headword: string;
  line: number;
  senses: ExtraSense[];
}

const splitVariants = (s: string, sep: RegExp) =>
  s
    .split(sep)
    .map((x) => x.trim())
    .filter(Boolean);

export function parseExtrasFile(file: string, text: string, errors: DataError[]): ExtraWord[] {
  const words: ExtraWord[] = [];
  let cur: ExtraWord | null = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    if (t.startsWith('@')) {
      cur = { headword: t.slice(1).split('|')[0].trim(), line, senses: [] };
      words.push(cur);
      return;
    }
    if (t.startsWith('-')) {
      if (!cur) {
        errors.push({ file, line, message: '見出しの前に語義行がある' });
        return;
      }
      const cols = t.slice(1).split('|').map((c) => c.trim());
      if (cols.length < 4 || cols.length > 5) {
        errors.push({ file, line, message: `列の数が ${cols.length}（4〜5 列）` });
        return;
      }
      const [core = '', contrast = '', para = '', misuse = '', emoji = ''] = cols;
      (cur as ExtraWord).senses.push({
        core: splitVariants(core, /・/),
        contrast: splitVariants(contrast, /・/),
        paraphrase: splitVariants(para, /\s+\/\s+/),
        ...(misuse ? { misuse } : {}),
        ...(emoji ? { emoji } : {}),
        line,
      });
      return;
    }
    errors.push({ file, line, message: '行の書式が不正（@ か - で始める）' });
  });
  return words;
}

const JA = /[\u3040-\u30ff\u3400-\u9fff]/;

/** 単語ファイルとの対応（語順・語義数）と各項目の書式を確かめ、問題がなければ語義に付ける */
export function attachExtras(file: string, words: ParsedWord[], extras: ExtraWord[], errors: DataError[]): void {
  const n = Math.max(words.length, extras.length);
  for (let i = 0; i < n; i++) {
    const w = words[i];
    const x = extras[i];
    if (!w || !x) {
      const line = x?.line ?? w?.line ?? 0;
      errors.push({ file, line, message: `語の数が単語ファイルと違う（単語 ${words.length}・補助 ${extras.length}）` });
      return;
    }
    if (w.headword !== x.headword) {
      errors.push({ file, line: x.line, message: `見出しが単語ファイルと違う: ${x.headword}（単語ファイルは ${w.headword}）` });
      return; // ずれたら以降は全部ずれるので止める
    }
    if (w.senses.length !== x.senses.length) {
      errors.push({ file, line: x.line, message: `${x.headword}: 語義の数が単語ファイルと違う（${w.senses.length} と ${x.senses.length}）` });
      continue;
    }
    x.senses.forEach((e, si) => {
      const err = (message: string) => errors.push({ file, line: e.line, message: `${x.headword}: ${message}` });
      if (e.core.length > 3) err(`核が ${e.core.length} 通り（3 まで）`);
      for (const c of e.core) if ([...c].length > 3 || /[a-zA-Z]/.test(c)) err(`核「${c}」は 1〜3 文字の日本語`);
      if (e.contrast.length > 2) err(`対が ${e.contrast.length} 通り（2 まで）`);
      for (const c of e.contrast) if (e.core.includes(c)) err(`対「${c}」が核と同じ`);
      if (e.paraphrase.length > 2) err(`言い換えが ${e.paraphrase.length} 通り（2 まで）`);
      for (const p of e.paraphrase) if (JA.test(p)) err(`言い換え「${p}」に日本語が混ざっている`);
      if (e.misuse) {
        const marks = [...e.misuse.matchAll(MARK)];
        if (marks.length !== 1) err(`誤用例文の {{ }} が ${marks.length} 個`);
        else if (!spanHasHeadword(marks[0][1], w.headword)) err(`誤用例文の {{${marks[0][1]}}} に見出し語の形が含まれない`);
      }
      if (e.emoji && (/[a-zA-Z0-9]/.test(e.emoji) || JA.test(e.emoji))) err(`絵文字の欄に文字がある: ${e.emoji}`);
      const s = w.senses[si];
      if (e.core.length) s.core = e.core;
      if (e.contrast.length) s.contrast = e.contrast;
      if (e.paraphrase.length) s.paraphrase = e.paraphrase;
      if (e.misuse) s.misuse = e.misuse;
      if (e.emoji) s.emoji = e.emoji;
    });
  }
}

// ---------------- 追加の例文（src/data/examples/NN-name.txt） ----------------
/*
 * 単語ファイルと同じ名前・同じ語順・同じ語義順:
 *   @ 見出し
 *   - 英語例文2({{ }}) | 和訳2 | 英語例文3({{ }}) | 和訳3
 * 「-」だけの行は追加の例文なし（基本の語義など）。
 */
export interface ExampleWord {
  headword: string;
  line: number;
  senses: { examples: { en: string; ja: string }[]; line: number }[];
}

export function parseExamplesFile(file: string, text: string, errors: DataError[]): ExampleWord[] {
  const words: ExampleWord[] = [];
  let cur: ExampleWord | null = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    if (t.startsWith('@')) {
      cur = { headword: t.slice(1).split('|')[0].trim(), line, senses: [] };
      words.push(cur);
      return;
    }
    if (t.startsWith('-')) {
      if (!cur) {
        errors.push({ file, line, message: '見出しの前に語義行がある' });
        return;
      }
      const body = t.slice(1).trim();
      const cols = body ? body.split('|').map((c) => c.trim()) : [];
      if (cols.length % 2 !== 0) {
        errors.push({ file, line, message: `列の数が ${cols.length}（英文と訳の組で 2 か 4 列）` });
        return;
      }
      const examples: { en: string; ja: string }[] = [];
      for (let k = 0; k < cols.length; k += 2) if (cols[k] || cols[k + 1]) examples.push({ en: cols[k], ja: cols[k + 1] });
      (cur as ExampleWord).senses.push({ examples, line });
      return;
    }
    errors.push({ file, line, message: '行の書式が不正（@ か - で始める）' });
  });
  return words;
}

/** 単語ファイルとの対応と各例文の書式を確かめ、問題がなければ語義に付ける */
export function attachExamples(file: string, words: ParsedWord[], extra: ExampleWord[], errors: DataError[]): void {
  const n = Math.max(words.length, extra.length);
  for (let i = 0; i < n; i++) {
    const w = words[i];
    const x = extra[i];
    if (!w || !x) {
      errors.push({ file, line: x?.line ?? w?.line ?? 0, message: `語の数が単語ファイルと違う（単語 ${words.length}・例文 ${extra.length}）` });
      return;
    }
    if (w.headword !== x.headword) {
      errors.push({ file, line: x.line, message: `見出しが単語ファイルと違う: ${x.headword}（単語ファイルは ${w.headword}）` });
      return;
    }
    if (w.senses.length !== x.senses.length) {
      errors.push({ file, line: x.line, message: `${x.headword}: 語義の数が単語ファイルと違う（${w.senses.length} と ${x.senses.length}）` });
      continue;
    }
    x.senses.forEach((e, si) => {
      const err = (message: string) => errors.push({ file, line: e.line, message: `${x.headword}: ${message}` });
      const s = w.senses[si];
      const ok: { en: string; ja: string }[] = [];
      for (const ex of e.examples) {
        const marks = [...ex.en.matchAll(MARK)];
        if (!ex.en || !ex.ja) err('例文か訳が空');
        else if (marks.length !== 1) err(`例文の {{ }} が ${marks.length} 個`);
        else if (!spanHasHeadword(marks[0][1], w.headword)) err(`{{${marks[0][1]}}} に見出し語の形が含まれない`);
        else if (/[{}]/.test(ex.en.replace(MARK, ''))) err('例文の括弧 { } が不正');
        else if (ex.en === s.exampleEn || ok.some((o) => o.en === ex.en)) err('同じ例文が重複している');
        else ok.push(ex);
      }
      if (ok.length) s.moreExamples = ok;
    });
  }
}

// ---------------- 核のイメージ（src/data/cores/NN-name.txt） ----------------
//
// 多義語を 1 つの概念として捉えるための補助データ。単語ファイルとは別のファイル分けで、見出しで結び付ける。
//   @ 見出し | 型（動きの型。無ければ none）
//   core | 核のイメージ（語義を貫く 1 つの像）
//   - 核からこの語義への道筋 → 短い訳語      （単語ファイルの語義と同じ順番・同じ数）
//   - * 別の語（核とは無関係） → 短い訳語     （つづりが同じだけの別の語。無理に結び付けない）

export const CORE_SCHEMAS = [
  'direct', 'fit', 'hold', 'cover', 'cross', 'part', 'fill', 'draw',
  'push', 'rise', 'fall', 'turn', 'join', 'spread', 'stand', 'mark',
] as const;
export type CoreSchema = (typeof CORE_SCHEMAS)[number];

export interface CoreEntry {
  /** 動きの型（無ければ省略） */
  schema?: CoreSchema;
  /** 核のイメージ */
  core: string;
  /** 語義ごとの道筋（単語の語義と同じ順番）。別の語（同綴異義）は unrelated */
  branches: { text: string; gloss: string; unrelated?: true }[];
  /**
   * 近い語義の組（語義と同じ順番。同じ番号どうしはニュアンス違いにすぎない。0 = どれとも近くない）。
   * 近い語義は「文脈で選ぶ」問題の誤答にしない（間違い探しになるため）。無ければ省略
   */
  near?: number[];
}

export interface ParsedNear {
  headword: string;
  /** 語義番号（1 始まり） */
  senses: number[];
  file: string;
  line: number;
}

/** 近い語義の表: 1 行に 1 組 `見出し語 | 1 2` */
export function parseNearFile(file: string, text: string, errors: DataError[]): ParsedNear[] {
  const out: ParsedNear[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    const [head, nums] = t.split('|').map((x) => x.trim());
    const senses = (nums ?? '').split(/\s+/).filter(Boolean).map(Number);
    if (!head || senses.length < 2 || senses.some((n) => !Number.isInteger(n) || n < 1) || new Set(senses).size !== senses.length) {
      errors.push({ file, line: i + 1, message: `読めない行: ${t.slice(0, 30)}` });
      return;
    }
    out.push({ headword: head, senses, file, line: i + 1 });
  });
  return out;
}

export interface ParsedCore extends CoreEntry {
  headword: string;
  file: string;
  line: number;
}

export function parseCoresFile(file: string, text: string, errors: DataError[]): ParsedCore[] {
  const out: ParsedCore[] = [];
  let cur: ParsedCore | null = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    const err = (message: string) => void errors.push({ file, line, message });
    if (!t || t.startsWith('#')) return;
    if (t.startsWith('@')) {
      const [headword, schema] = t.slice(1).split('|').map((x) => x.trim());
      if (!headword) return err('見出しがない');
      cur = { headword, core: '', branches: [], file, line };
      if (schema && schema !== 'none') {
        if ((CORE_SCHEMAS as readonly string[]).includes(schema)) cur.schema = schema as CoreSchema;
        else err(`型が不正: ${schema}`);
      }
      out.push(cur);
      return;
    }
    if (!cur) return err('見出しより前に行がある');
    if (t.startsWith('core')) {
      const core = t.split('|').slice(1).join('|').trim();
      if (!core) return err('核が空');
      if (cur.core) return err('核が 2 つある');
      cur.core = core;
      return;
    }
    if (t.startsWith('-')) {
      let body = t.slice(1).trim();
      const unrelated = body.startsWith('*');
      if (unrelated) body = body.slice(1).trim();
      const at = body.lastIndexOf('→');
      if (at < 0) return err('「→ 訳語」がない');
      const branch = { text: body.slice(0, at).trim(), gloss: body.slice(at + 1).trim() };
      if (!branch.text || !branch.gloss) return err('道筋か訳語が空');
      cur.branches.push(unrelated ? { ...branch, unrelated: true } : branch);
      return;
    }
    err(`読めない行: ${t.slice(0, 20)}`);
  });
  return out;
}

/** 核のデータを単語と突き合わせて検証し、見出し → 核 の表にする */
export function buildCores(cores: ParsedCore[], words: Pick<DataWord, 'headword' | 'senses'>[], errors: DataError[], near: ParsedNear[] = []): Record<string, CoreEntry> {
  const byHead = new Map(words.map((w) => [w.headword, w]));
  const out: Record<string, CoreEntry> = {};
  for (const c of cores) {
    const err = (message: string) => void errors.push({ file: c.file, line: c.line, message: `${c.headword}: ${message}` });
    const w = byHead.get(c.headword);
    if (!w) {
      err('単語データにない見出し');
      continue;
    }
    if (out[c.headword]) err('同じ見出しが 2 回ある');
    if (!c.core) err('核がない');
    if ([...c.core].length > 20) err(`核が長い（${[...c.core].length} 字）`);
    if (c.branches.length !== w.senses.length) err(`道筋の数が語義の数と違う（語義 ${w.senses.length}・道筋 ${c.branches.length}）`);
    if (c.branches.length > 0 && c.branches.every((b) => b.unrelated)) err('すべての語義が「別の語」になっている');
    const entry: CoreEntry = { core: c.core, branches: c.branches };
    if (c.schema) entry.schema = c.schema;
    out[c.headword] = entry;
  }
  let group: Record<string, number> = {};
  for (const n of near) {
    const err = (message: string) => void errors.push({ file: n.file, line: n.line, message: `${n.headword}: ${message}` });
    const e = out[n.headword];
    if (!e) {
      err('核のない見出し（近い語義は核のある多義語にだけ付けられる）');
      continue;
    }
    if (n.senses.some((k) => k > e.branches.length)) {
      err('語義番号が語義の数を超えている');
      continue;
    }
    e.near ??= e.branches.map(() => 0);
    if (n.senses.some((k) => e.near![k - 1] !== 0)) {
      err('同じ語義が 2 つの組に入っている');
      continue;
    }
    const g = (group[n.headword] = (group[n.headword] ?? 0) + 1);
    for (const k of n.senses) e.near[k - 1] = g;
  }
  group = {};
  return out;
}

// ---------------- 説明（src/data/notes） ----------------
//
// 単語に添える短い説明（語形の成り立ち・覚え方など）。1 行に 1 語:
//   見出し語 | 説明
// 見出しは大文字小文字を区別せずに単語データと結び付ける。1 語に 1 行まで。

/** 説明の最大の長さ（字） */
export const NOTE_MAX_LENGTH = 220;

export interface ParsedNote {
  headword: string;
  note: string;
  file: string;
  line: number;
}

/** 説明のファイルを読む。書式の誤り（区切りがない・空・長すぎる）はエラー */
export function parseNotesFile(file: string, text: string, errors: DataError[]): ParsedNote[] {
  const out: ParsedNote[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    const err = (message: string) => void errors.push({ file, line, message });
    const at = t.indexOf('|');
    if (at < 0) return err(`「見出し | 説明」の形でない: ${t.slice(0, 30)}`);
    const headword = t.slice(0, at).trim().replace(/\s+/g, ' ');
    const note = t.slice(at + 1).trim();
    if (!headword) return err('見出しがない');
    if (!note) return err(`${headword}: 説明が空`);
    const len = [...note].length;
    if (len > NOTE_MAX_LENGTH) return err(`${headword}: 説明が長い（${len} 字。${NOTE_MAX_LENGTH} 字まで）`);
    out.push({ headword, note, file, line });
  });
  return out;
}

/**
 * 説明を単語と突き合わせて 見出し（小文字）→ 説明 の表にする。
 * 単語データにない見出し・2 回目以降の同じ見出しは warnings に入れて飛ばす（ビルドは止めない）。
 */
export function buildNotes(notes: ParsedNote[], words: Pick<DataWord, 'headword'>[], warnings: DataError[]): Record<string, string> {
  const heads = new Set(words.map((w) => w.headword.toLowerCase()));
  const out: Record<string, string> = {};
  const firstAt = new Map<string, ParsedNote>();
  for (const n of notes) {
    const key = n.headword.toLowerCase();
    const warn = (message: string) => void warnings.push({ file: n.file, line: n.line, message: `${n.headword}: ${message}` });
    if (!heads.has(key)) {
      warn('単語データにない見出し（飛ばします）');
      continue;
    }
    const prev = firstAt.get(key);
    if (prev) {
      warn(`同じ見出しの説明が 2 つある（先の ${prev.file}:${prev.line} を使います）`);
      continue;
    }
    firstAt.set(key, n);
    out[key] = n.note;
  }
  return out;
}
