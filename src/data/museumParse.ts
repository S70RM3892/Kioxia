/**
 * 語源博物館（接頭辞・語根・接尾辞）のデータ。src/data/museum/*.txt を読む。
 * 書式は src/data/museum/1-prefix.txt の先頭を参照。
 * 画面からもテストからも使うので、Vite の機能（import.meta.glob など）はここでは使わない。
 */

export type RoomId = 'prefix' | 'root' | 'suffix';
export const ROOM_IDS: RoomId[] = ['prefix', 'root', 'suffix'];

export interface MuseumPart {
  /** 例語のつづりの一部（例語の大文字小文字のまま） */
  text: string;
  /** その部分の意味 */
  gloss: string;
  /** 形は同じでも別の語源（absent の sent など）。他の展示へリンクしない */
  unrelated: boolean;
}

export interface MuseumExample {
  word: string;
  parts: MuseumPart[];
  meaning: string;
}

export interface Exhibit {
  /** 部屋 + 形（例: root:spect-spic）。部屋の中で一意 */
  id: string;
  room: RoomId;
  /** 展示ケース（部屋の中の分類） */
  gallery: string;
  /** 形と異形（ハイフンなし・小文字） */
  forms: string[];
  meaning: string;
  origin: string;
  /** 推測のコツ・注意 */
  notes: string[];
  examples: MuseumExample[];
}

export interface Gallery {
  name: string;
  exhibits: Exhibit[];
}

export interface Room {
  id: RoomId;
  name: string;
  blurb: string;
  galleries: Gallery[];
}

export interface MuseumError {
  file: string;
  line: number;
  message: string;
}

export interface Museum {
  rooms: Room[];
  exhibits: Exhibit[];
  byId: Map<string, Exhibit>;
  /** 形（小文字）→ その形を持つ展示 */
  byForm: Map<string, Exhibit[]>;
  /** 例語（小文字）→ その語を例に載せている展示 */
  byWord: Map<string, { exhibit: Exhibit; example: MuseumExample }[]>;
}

const normForm = (s: string) => s.trim().replace(/^-+|-+$/g, '').toLowerCase();

/** 1 ファイル = 1 部屋 */
export function parseMuseumFile(file: string, text: string, errors: MuseumError[]): Room | null {
  let room: Room | null = null;
  let gallery: Gallery | null = null;
  let exhibit: Exhibit | null = null;
  const err = (line: number, message: string) => errors.push({ file, line, message });

  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const s = raw.trim();
    if (!s) return;
    if (s.startsWith('# 部屋:')) {
      const [id, name, blurb] = s.slice('# 部屋:'.length).split('|').map((x) => x.trim());
      if (room) return err(line, '部屋は 1 ファイルに 1 つだけ');
      if (!ROOM_IDS.includes(id as RoomId)) return err(line, `部屋の id が不明: ${id}`);
      room = { id: id as RoomId, name: name ?? id, blurb: blurb ?? '', galleries: [] };
      return;
    }
    if (s.startsWith('## ')) {
      if (!room) return err(line, '部屋の行より前に展示ケースがある');
      gallery = { name: s.slice(3).trim(), exhibits: [] };
      (room as Room).galleries.push(gallery);
      exhibit = null;
      return;
    }
    if (s.startsWith('#')) return; // コメント
    if (s.startsWith('@')) {
      if (!room || !gallery) return err(line, '展示ケースの行より前に展示がある');
      const cols = s.slice(1).split('|').map((x) => x.trim());
      if (cols.length !== 3 || cols.some((c) => !c)) return err(line, '展示の行は「@ 形 | 意味 | 由来」の 3 列');
      const forms = cols[0].split('/').map(normForm).filter(Boolean);
      if (!forms.length || forms.some((f) => !/^[a-z]+$/.test(f))) return err(line, `形は英字だけ: ${cols[0]}`);
      exhibit = {
        id: `${(room as Room).id}:${forms.join('-')}`,
        room: (room as Room).id,
        gallery: gallery.name,
        forms,
        meaning: cols[1],
        origin: cols[2],
        notes: [],
        examples: [],
      };
      gallery.exhibits.push(exhibit);
      return;
    }
    if (s.startsWith('?')) {
      if (!exhibit) return err(line, '展示より前に注意書きがある');
      exhibit.notes.push(s.slice(1).trim());
      return;
    }
    if (s.startsWith('-')) {
      if (!exhibit) return err(line, '展示より前に例語がある');
      const cols = s.slice(1).split('|').map((x) => x.trim());
      if (cols.length !== 3 || cols.some((c) => !c)) return err(line, '例語の行は「- 例語 | 部分=意味 + … | 例語の意味」の 3 列');
      const [word, partsText, meaning] = cols;
      const parts: MuseumPart[] = [];
      for (const p of partsText.split(' + ')) {
        const eq = p.indexOf('=');
        if (eq <= 0) return err(line, `部分は「つづり=意味」: ${p}`);
        let t = p.slice(0, eq).trim();
        const unrelated = t.startsWith('~');
        if (unrelated) t = t.slice(1);
        const gloss = p.slice(eq + 1).trim();
        if (!t || !gloss) return err(line, `部分のつづりか意味が空: ${p}`);
        parts.push({ text: t, gloss, unrelated });
      }
      if (parts.length < 2) return err(line, `部分が 1 つしかない: ${word}`);
      const joined = parts.map((p) => p.text).join('');
      if (joined.toLowerCase() !== word.toLowerCase()) return err(line, `部分をつなげると ${joined} で、例語 ${word} と一致しない`);
      if (!parts.some((p) => !p.unrelated && exhibit!.forms.includes(p.text.toLowerCase())))
        return err(line, `${word} に展示の形（${exhibit.forms.join(' / ')}）の部分がない`);
      exhibit.examples.push({ word, parts, meaning });
      return;
    }
    err(line, `読めない行: ${s}`);
  });

  if (!room) {
    err(0, '部屋の行（# 部屋: …）がない');
    return null;
  }
  for (const g of (room as Room).galleries) {
    for (const e of g.exhibits) if (!e.examples.length) err(0, `${e.id} に例語がない`);
  }
  return room;
}

/** ファイル名 → 本文 から博物館を組み立てる（ファイル名順） */
export function buildMuseum(files: Record<string, string>, errors: MuseumError[] = []): Museum {
  const rooms: Room[] = [];
  for (const name of Object.keys(files).sort()) {
    const r = parseMuseumFile(name, files[name], errors);
    if (r) rooms.push(r);
  }
  rooms.sort((a, b) => ROOM_IDS.indexOf(a.id) - ROOM_IDS.indexOf(b.id));
  const exhibits = rooms.flatMap((r) => r.galleries.flatMap((g) => g.exhibits));
  const byId = new Map<string, Exhibit>();
  const byForm = new Map<string, Exhibit[]>();
  const byWord = new Map<string, { exhibit: Exhibit; example: MuseumExample }[]>();
  for (const e of exhibits) {
    if (byId.has(e.id)) errors.push({ file: e.room, line: 0, message: `展示の id が重複: ${e.id}` });
    byId.set(e.id, e);
    for (const f of e.forms) byForm.set(f, [...(byForm.get(f) ?? []), e]);
    for (const ex of e.examples) {
      const k = ex.word.toLowerCase();
      byWord.set(k, [...(byWord.get(k) ?? []), { exhibit: e, example: ex }]);
    }
  }
  return { rooms, exhibits, byId, byForm, byWord };
}

/** 例語の中で、その展示の形にあたる部分か */
export function isExhibitPart(exhibit: Exhibit, part: MuseumPart): boolean {
  return !part.unrelated && exhibit.forms.includes(part.text.toLowerCase());
}

/**
 * 例語の部分から、別の展示へのリンク先を決める。
 * 語頭は接頭辞、語末は接尾辞、間は語根を優先して探し、その部屋で 1 つに決まるときだけ返す
 * （in-「否定」と in-「中へ」のように決まらないときはリンクしない）。
 */
export function linkedExhibit(museum: Museum, current: Exhibit, example: MuseumExample, index: number): Exhibit | undefined {
  const part = example.parts[index];
  if (!part || part.unrelated || isExhibitPart(current, part)) return undefined;
  const cands = (museum.byForm.get(part.text.toLowerCase()) ?? []).filter((e) => e.id !== current.id);
  if (!cands.length) return undefined;
  const last = example.parts.length - 1;
  // 語頭に接尾辞、語中・語末に接頭辞は来ない（civil の il を否定の il- にしない）
  const order: RoomId[] = index === 0 ? ['prefix', 'root'] : index === last ? ['suffix', 'root'] : ['root', 'suffix'];
  for (const room of order) {
    const inRoom = cands.filter((e) => e.room === room);
    if (inRoom.length === 1) return inRoom[0];
    if (inRoom.length > 1) return undefined;
  }
  return undefined;
}

/** 形・意味・例語で展示をさがす */
export function searchExhibits(museum: Museum, query: string): Exhibit[] {
  const q = query.trim().toLowerCase().replace(/^-+|-+$/g, '');
  if (!q) return [];
  const score = (e: Exhibit): number => {
    if (e.forms.includes(q)) return 0;
    if (e.forms.some((f) => f.startsWith(q))) return 1;
    if (e.examples.some((x) => x.word.toLowerCase() === q)) return 2;
    if (e.examples.some((x) => x.word.toLowerCase().startsWith(q))) return 3;
    if (e.meaning.includes(q) || e.examples.some((x) => x.meaning.includes(q))) return 4;
    return -1;
  };
  return museum.exhibits
    .map((e) => ({ e, s: score(e) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s)
    .map((x) => x.e);
}

/** 例語を「pre（前もって）＋ dict（言う）」の形で */
export function formatBreakdown(example: MuseumExample): string {
  return example.parts.map((p) => `${p.text}（${p.gloss}）`).join(' ＋ ');
}
