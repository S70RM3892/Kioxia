/**
 * シグネチャー物体: その人の直近 7 日の正誤から決まる 3D の形（純粋関数）。
 *
 * 形の読み方（見れば学習の様子が分かるように、すべて数字から決める）:
 * - 突起の数と長さ … 日ごとの解答数（7 日 = 7 方向。解いていない日はへこむ）
 * - 表面のなめらかさ … 正答率（間違いが多いほど、ささくれ立つ）
 * - 色 … 定着率（復習の正答率。高いほどアクセント色、低いほど赤み）
 * - ねじれと細部 … その人固有（ID から決まる）。同じ成績でも同じ形にはならない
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
    seed: seedOf(row.user_id),
  };
}

// 決定的な値ノイズ（球面上の荒れに使う）
function hash3(x: number, y: number, z: number, s: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + s * 913.3) * 43758.5453;
  return n - Math.floor(n);
}
function noise3(x: number, y: number, z: number, s: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(hash3(xi, yi, zi, s), hash3(xi + 1, yi, zi, s), u), l(hash3(xi, yi + 1, zi, s), hash3(xi + 1, yi + 1, zi, s), u), v),
    l(l(hash3(xi, yi, zi + 1, s), hash3(xi + 1, yi, zi + 1, s), u), l(hash3(xi, yi + 1, zi + 1, s), hash3(xi + 1, yi + 1, zi + 1, s), u), v),
    w,
  );
}

/**
 * 方向（単位ベクトル）ごとの半径。
 * 7 つの突起は赤道より少し上下にずらしてらせん状に並べ、緯度でねじる（ねじれの向き・強さは固有）。
 */
export function radiusAt(p: SignatureParams, x: number, y: number, z: number): number {
  const lon = Math.atan2(z, x);
  const lat = Math.asin(Math.max(-1, Math.min(1, y)));
  const twist = (p.seed[0] - 0.5) * 2.4;
  const sharp = 2.2 + p.seed[1] * 1.6;
  let bump = 0;
  let rough = 0;
  let wsum = 0;
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + p.seed[2] * Math.PI * 2 + lat * twist;
    const tilt = Math.sin(i * 2.4 + p.seed[3] * 6.28) * 0.5;
    let d = Math.abs(lon - a) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    const w = Math.exp(-(d * d) * sharp) * Math.exp(-((lat - tilt) * (lat - tilt)) * 1.6);
    bump += w * (p.lobes[i] - 0.35);
    rough += w * p.rough[i];
    wsum += w;
  }
  const localRough = wsum > 0 ? rough / wsum : p.roughness;
  // 誤答が多い方向ほど細かくささくれる
  const r = Math.min(1, 0.35 * p.roughness + 0.9 * localRough);
  const n = noise3(x * 5 + 3, y * 5 + 7, z * 5 + 11, p.seed[1] * 10) - 0.5;
  const fine = noise3(x * 13, y * 13, z * 13, p.seed[2] * 10) - 0.5;
  return p.scale * (0.62 + 0.55 * bump + r * (0.34 * n + 0.22 * fine));
}

export interface Mesh {
  /** 頂点（x, y, z を並べたもの） */
  positions: Float32Array;
  /** 三角形（頂点番号 3 つずつ） */
  indices: Uint16Array;
}

/** 緯度経度の格子から面を作る */
export function buildMesh(p: SignatureParams, rows = 30, cols = 44): Mesh {
  const positions = new Float32Array((rows + 1) * (cols + 1) * 3);
  let k = 0;
  for (let i = 0; i <= rows; i++) {
    const th = (i / rows) * Math.PI;
    for (let j = 0; j <= cols; j++) {
      const ph = (j / cols) * Math.PI * 2;
      const x = Math.sin(th) * Math.cos(ph), y = Math.cos(th), z = Math.sin(th) * Math.sin(ph);
      const r = Math.max(0.12, radiusAt(p, x, y, z));
      positions[k++] = x * r;
      positions[k++] = y * r;
      positions[k++] = z * r;
    }
  }
  const indices = new Uint16Array(rows * cols * 6);
  k = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const a = i * (cols + 1) + j, b = a + cols + 1;
      indices[k++] = a; indices[k++] = b; indices[k++] = a + 1;
      indices[k++] = a + 1; indices[k++] = b; indices[k++] = b + 1;
    }
  }
  return { positions, indices };
}
