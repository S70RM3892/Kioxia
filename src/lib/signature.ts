/**
 * シグネチャー物体: その人の直近 7 日の正誤から決まる 3D の形（純粋関数）。
 *
 * 形の読み方（見れば学習の様子が分かるように、すべて数字から決める）:
 * - 太いトゲ 7 本の長さ … 日ごとの解答数（解いていない日は短い切り株）
 * - 細いトゲの本数 … 7 日の解答数（多いほど密）
 * - トゲの曲がり・不ぞろい … その日の誤答率（正確ならまっすぐ鋭い）
 * - 色の鮮やかさ … 定着率（復習の正答率）
 * - 色あい・トゲの角数・太さ・並び方（円盤〜ウニ〜紡錘）・渦 … その人固有（ID から決まる）
 */
import type { RankingRow } from './ranking';

export interface SignatureDay {
  answers: number;
  correct: number;
}

export interface SignatureParams {
  /** 7 方向の突起の長さ（0〜1）。古い日 → 今日 */
  lobes: number[];
  /** 方向ごとの荒れ（0 = なめらか、1 = ささくれ）。その日の誤答率 */
  rough: number[];
  /** 全体の荒れ（7 日の誤答率） */
  roughness: number;
  /** 定着率（0〜1）。無ければ正答率 */
  retention: number;
  /** 全体の大きさ（解答数が多いほど大きい、0.75〜1.15） */
  scale: number;
  /** トゲの密度（7 日の解答数、0〜1） */
  density: number;
  /** 固有の値（0〜1 を 4 つ） */
  seed: [number, number, number, number];
}

/** 文字列から 0〜1 の値を 4 つ（決定的） */
export function seedOf(id: string): [number, number, number, number] {
  let h = 2166136261;
  const out: number[] = [];
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i) + k * 131;
      h = Math.imul(h, 16777619);
    }
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995);
    out.push(((h >>> 0) % 10007) / 10007);
  }
  return out as [number, number, number, number];
}

/** サーバーの days 列（[日付, 解答, 正解, …] の配列）を、今日までの 7 日ぶんに並べる */
export function daysOf(raw: unknown, today: Date = new Date()): SignatureDay[] {
  const map = new Map<string, SignatureDay>();
  if (Array.isArray(raw)) {
    for (const r of raw) {
      if (!Array.isArray(r)) continue;
      const answers = Math.max(0, Number(r[1]) || 0);
      map.set(String(r[0]), { answers, correct: Math.min(answers, Math.max(0, Number(r[2]) || 0)) });
    }
  }
  // 日本時間の日付で並べる（サーバーと同じ）
  const jst = new Date(today.getTime() + 9 * 3600 * 1000);
  const out: SignatureDay[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(jst.getTime() - i * 24 * 3600 * 1000);
    out.push(map.get(d.toISOString().slice(0, 10)) ?? { answers: 0, correct: 0 });
  }
  return out;
}

export function signatureParams(row: Pick<RankingRow, 'user_id' | 'answers' | 'correct' | 'review_answers' | 'review_correct'>, days: SignatureDay[]): SignatureParams {
  const total = days.reduce((a, d) => a + d.answers, 0);
  // 日別が無い（古いサーバー）ときは合計を 7 日に均す
  const ds = total > 0 ? days : Array.from({ length: 7 }, () => ({ answers: row.answers / 7, correct: row.correct / 7 }));
  const max = Math.max(1, ...ds.map((d) => d.answers));
  const acc = row.answers > 0 ? row.correct / row.answers : 1;
  const rv = row.review_answers ?? 0;
  return {
    // 平方根で均す: 1 日だけ突出しても他の日が消えない
    lobes: ds.map((d) => Math.sqrt(d.answers / max)),
    rough: ds.map((d) => (d.answers > 0 ? 1 - d.correct / d.answers : 0)),
    roughness: 1 - acc,
    retention: rv > 0 ? Math.min(1, (row.review_correct ?? 0) / rv) : acc,
    scale: 0.75 + 0.4 * Math.min(1, Math.log10(1 + row.answers) / 3),
    density: Math.min(1, Math.log10(1 + row.answers) / 3),
    seed: seedOf(row.user_id),
  };
}

type V3 = [number, number, number];

function mulberry(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** その人固有の「体つき」（ID だけで決まる。成績が変わっても変わらない） */
export interface SignatureTraits {
  /** トゲの断面の角数（3〜6） */
  sides: number;
  /** 並び方: 1 未満は円盤・王冠、1 付近はウニ、1 より上は紡錘 */
  flat: number;
  /** トゲの根元の太さ */
  fat: number;
  /** 細いトゲの長さの比 */
  minor: number;
  /** 渦（全部のトゲが同じ向きに流れる量。符号で向き） */
  curl: number;
  /** トゲ自身のねじれ */
  twist: number;
  /** 色あい（0〜360） */
  hue: number;
}

export function traitsOf(seed: SignatureParams['seed']): SignatureTraits {
  return {
    sides: 3 + Math.floor(seed[1] * 4),
    flat: Math.exp((seed[0] - 0.5) * 2.4),
    fat: 0.045 + 0.085 * seed[2],
    minor: 0.3 + 0.45 * ((seed[0] * 7.3 + seed[3] * 3.1) % 1),
    curl: (((seed[1] * 5.7 + seed[2] * 2.3) % 1) - 0.5) * 0.9,
    twist: (((seed[2] * 9.1 + seed[3] * 4.7) % 1) - 0.5) * 2.4,
    hue: seed[3] * 360,
  };
}

export interface Mesh {
  /** 頂点（x, y, z を並べたもの） */
  positions: Float32Array;
  /** 三角形（頂点番号 3 つずつ、外向きが表） */
  indices: Uint16Array;
  /** 面ごとの明るさの足し（芯 0 〜 トゲの先 1） */
  tones: Float32Array;
  /** 太いトゲ 7 本の先端（テスト・検証用） */
  tips: V3[];
}

/** 芯（面取りした球）＋ 太いトゲ 7 本（日）＋ 細いトゲ（解答数ぶん）を組み立てる */
export function buildMesh(p: SignatureParams): Mesh {
  const t = traitsOf(p.seed);
  const rand = mulberry(Math.floor(p.seed[0] * 65536) * 65536 + Math.floor(p.seed[1] * 65536));
  const pos: number[] = [];
  const idx: number[] = [];
  const tones: number[] = [];
  const vert = (v: V3) => (pos.push(v[0], v[1], v[2]), pos.length / 3 - 1);
  /** inside から見て外向きになる順で面を足す */
  const tri = (a: number, b: number, c: number, inside: V3, tone: number) => {
    const A: V3 = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]];
    const u: V3 = [pos[b * 3] - A[0], pos[b * 3 + 1] - A[1], pos[b * 3 + 2] - A[2]];
    const w: V3 = [pos[c * 3] - A[0], pos[c * 3 + 1] - A[1], pos[c * 3 + 2] - A[2]];
    const n = cross(u, w);
    const out = n[0] * (A[0] - inside[0]) + n[1] * (A[1] - inside[1]) + n[2] * (A[2] - inside[2]);
    if (out >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
    tones.push(tone);
  };

  // --- 芯: 正二十面体を 1 回割って、頂点を少しずらす ---
  const coreR = 0.27 * p.scale;
  const g = (1 + Math.sqrt(5)) / 2;
  let cv: V3[] = ([[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]] as V3[]).map(norm);
  let cf: V3[] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  {
    const mid = new Map<string, number>();
    const m = (a: number, b: number) => {
      const k = a < b ? `${a}_${b}` : `${b}_${a}`;
      let i = mid.get(k);
      if (i === undefined) {
        i = cv.push(norm([cv[a][0] + cv[b][0], cv[a][1] + cv[b][1], cv[a][2] + cv[b][2]])) - 1;
        mid.set(k, i);
      }
      return i;
    };
    const nf: V3[] = [];
    for (const [a, b, c] of cf) {
      const ab = m(a, b), bc = m(b, c), ca = m(c, a);
      nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    cf = nf;
  }
  cv = cv.map((v) => {
    const r = coreR * (0.88 + 0.24 * rand());
    return [v[0] * r, v[1] * r, v[2] * r];
  });
  const base = cv.map(vert);
  for (const [a, b, c] of cf) tri(base[a], base[b], base[c], [0, 0, 0], 0);

  // --- トゲの向き ---
  const yaw = p.seed[2] * Math.PI * 2;
  const fib = (i: number, n: number, jitter: number): V3 => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.39996323 + yaw + (rand() - 0.5) * jitter;
    // 並び方（円盤〜紡錘）は y を伸び縮みさせてから向きに直す
    return norm([Math.cos(a) * r, (y + (rand() - 0.5) * jitter * 0.3) * t.flat, Math.sin(a) * r]);
  };
  const dayDir = Array.from({ length: 7 }, (_, i) => fib(i, 7, 0.5));

  const spike = (d: V3, len: number, rb: number, miss: number, tone: number): V3 => {
    const ref: V3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = norm(cross(ref, d));
    const v = cross(d, u);
    // 渦は y 軸まわりの接線方向、誤答ぶんはでたらめな向きへ曲がる
    const swirl = norm(cross([0, 1, 0], d));
    const ra = rand() * Math.PI * 2;
    const bend: V3 = [0, 1, 2].map((k) => (swirl[k] * t.curl + (u[k] * Math.cos(ra) + v[k] * Math.sin(ra)) * miss * 0.75) * len) as V3;
    const start = coreR * 0.7;
    const at = (h: number, off: number): V3 => [d[0] * (start + h) + bend[0] * off, d[1] * (start + h) + bend[1] * off, d[2] * (start + h) + bend[2] * off];
    const ring = (c: V3, r: number, rot: number) =>
      Array.from({ length: t.sides }, (_, k) => {
        const a = (k / t.sides) * Math.PI * 2 + rot;
        return vert([c[0] + (u[0] * Math.cos(a) + v[0] * Math.sin(a)) * r, c[1] + (u[1] * Math.cos(a) + v[1] * Math.sin(a)) * r, c[2] + (u[2] * Math.cos(a) + v[2] * Math.sin(a)) * r]);
      });
    const c0 = at(0, 0), c1 = at(len * 0.5, 0.3), tipP = at(len, 1);
    const r0 = ring(c0, rb, 0), r1 = ring(c1, rb * 0.42, t.twist);
    const tip = vert(tipP);
    for (let k = 0; k < t.sides; k++) {
      const n = (k + 1) % t.sides;
      tri(r0[k], r0[n], r1[k], c0, tone * 0.45);
      tri(r0[n], r1[n], r1[k], c1, tone * 0.45);
      tri(r1[k], r1[n], tip, c1, tone);
    }
    return tipP;
  };

  // 太いトゲ（日）: 解いていない日は切り株
  const tips = dayDir.map((d, i) => spike(d, p.scale * (0.1 + 0.7 * p.lobes[i]), p.scale * t.fat * (0.8 + 0.5 * p.lobes[i]), p.rough[i], 1));

  // 細いトゲ: いちばん近い日に属し、その日の量と誤答率を受け継ぐ
  const count = Math.round((8 + 30 * p.density) * (0.6 + 0.8 * rand()));
  for (let j = 0; j < count; j++) {
    const d = fib(j, count, 1.2);
    let best = 0, bd = -2;
    for (let i = 0; i < 7; i++) {
      const dot = d[0] * dayDir[i][0] + d[1] * dayDir[i][1] + d[2] * dayDir[i][2];
      if (dot > bd) (bd = dot), (best = i);
    }
    if (bd > 0.93) continue; // 太いトゲと重なる
    const miss = p.rough[best];
    // 誤答が多い日は長さが不ぞろいになる
    const len = p.scale * (0.08 + 0.7 * p.lobes[best] * t.minor) * (1 - miss * rand() * 0.7) * (0.75 + 0.25 * rand());
    spike(d, len, p.scale * t.fat * 0.55, miss, 0.7);
  }

  return { positions: new Float32Array(pos), indices: new Uint16Array(idx), tones: new Float32Array(tones), tips };
}
