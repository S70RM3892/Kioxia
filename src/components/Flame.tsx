/**
 * 文字の後ろで燃える炎（風で右へたなびく影）。
 * 決まった形を描かず、ノイズから炎の場を計算して、しきい値で切り抜く。
 * - 文字が乗る胴の部分は必ず塗りが残る。大きさは中身の幅に合わせる。
 * - 境界はぼかさない。尾根型のノイズを使うので、舌の先は点に収束して尖る。
 * - 色はスキンごと（モノ = 1 色の影 / ベントー = 2 色 + 黒い縁 / グラス = 根元から先へ色が変わる）。
 * - 画面外・タブが裏のときは描かない。「動きを減らす」設定では 1 コマだけ描いて止める。
 */
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';

// 炎を出すかどうか（設定から切り替える。切ると文字だけになる）
let flamesOn = true;
const flameSubs = new Set<() => void>();
export function setFlamesEnabled(on: boolean): void {
  if (flamesOn === on) return;
  flamesOn = on;
  flameSubs.forEach((f) => f());
}
const subscribeFlames = (f: () => void) => (flameSubs.add(f), () => void flameSubs.delete(f));

const hash = (x: number, y: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const smooth = (t: number) => t * t * (3 - 2 * t);
function valueNoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = smooth(x - xi);
  const yf = smooth(y - yi);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}
const noise = (x: number, y: number) => valueNoise(x, y) * 0.65 + valueNoise(x * 2.1 + 7.3, y * 2.1 + 1.7) * 0.35;
const step = (a: number, b: number, x: number) => smooth(Math.min(1, Math.max(0, (x - a) / (b - a))));

type Rgb = [number, number, number];
const COLORS: Record<string, { base: Rgb; core: Rgb | null; edge: Rgb | null }> = {
  mono: { base: [215, 255, 62], core: null, edge: null },
  bento: { base: [255, 138, 42], core: [255, 210, 63], edge: [17, 17, 17] },
  glass: { base: [255, 96, 120], core: [255, 240, 200], edge: null },
};

interface Live {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** 中身（文字）の幅と高さ（CSS px） */
  w: number;
  th: number;
  level: number;
  /** 尾の長さの倍率 */
  tail: number;
  /** 高さの上限（CSS px）。画面の上端で直線に切れないよう、手前で消すため */
  maxH: number;
  seed: number;
  visible: boolean;
  /** CSS px での大きさ */
  W: number;
  H: number;
  pw: number;
  ph: number;
  image: ImageData | null;
}

const PAD_L = 10;
const MARGIN = 20;
const LEAN = 1.0;
// 表の行や上部バーに収まるよう、強さは高さより「右へ伸びる長さ」で表す
const REACH = [0, 0.5, 0.65, 0.8];
const TAIL = [0, 48, 70, 94];

function layout(f: Live) {
  const reach = REACH[f.level] * f.th;
  f.W = Math.ceil(f.w + PAD_L + TAIL[f.level] * f.tail + MARGIN);
  f.H = Math.min(f.maxH, Math.ceil(f.th + 10 + reach + 6 + MARGIN));
  // 画素数は必ず整数にする（画素密度が 2.6 倍などの端末で、書き込む位置がずれて縞になるのを防ぐ）
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  f.pw = Math.max(1, Math.round(f.W * dpr));
  f.ph = Math.max(1, Math.round(f.H * dpr));
  f.canvas.width = f.pw;
  f.canvas.height = f.ph;
  f.canvas.style.width = `${f.W}px`;
  f.canvas.style.height = `${f.H}px`;
  f.canvas.style.left = `${-PAD_L}px`;
  f.image = f.ctx.createImageData(f.pw, f.ph);
}

function draw(f: Live, t: number, skin: string) {
  if (!f.image || f.level <= 0) return;
  const { W, H, pw, ph, w, th, seed } = f;
  const data = f.image.data;
  data.fill(0);
  const col = COLORS[skin] ?? COLORS.mono;
  const reach = REACH[f.level] * th;
  const body = th + 9;
  const nameEnd = PAD_L + w;
  const sx = W / pw;
  const sy = H / ph;
  for (let py = 0; py < ph; py++) {
    const y = (ph - 1 - py) * sy; // 底からの高さ
    const lean = y * LEAN * (y > body * 0.5 ? 1 : 0.5);
    const ampY = 1.15 * Math.min(1, Math.max(0, (y - body * 0.55) / (th * 0.9)));
    const row = py * pw * 4;
    for (let px = 0; px < pw; px++) {
      const x = px * sx;
      const xs = x - lean; // 上ほど右へ倒す（風）
      const u = xs / W;
      const hb = body * (1 - step(nameEnd + 4, nameEnd + 26, x)) * step(-2, 5, x); // 文字が乗る胴
      const hf = reach * step(-0.02, 0.07, u) * Math.pow(Math.max(0, 1 - u), 0.45);
      const ht = hb + hf + (x > nameEnd ? body * 0.5 * Math.max(0, 1 - (x - nameEnd) / (W - nameEnd)) : 0);
      if (ht <= 0.5) continue;
      // 尾根型のノイズ: しきい値で切ると先が尖る
      const n0 = noise(xs / 16.25 - t * 1.35 + seed, y / 28.5 - t * 0.95);
      const n = 1 - Math.abs(2 * n0 - 1) * 1.15;
      let v = 1 - y / ht + (n - 0.5) * (ampY + (x > nameEnd ? 0.5 : 0)) * 1.75;
      // 端に届く前に必ず消す（直線で切れて見えないように）
      const e = Math.min(H - y, W - x) / 18;
      if (e < 1) v -= (1 - e) * (1 - e) * 4;
      if (v <= 0) continue;
      let c = col.base;
      if (col.core && v > 0.55) c = col.core;
      if (col.edge && v < 0.05) c = col.edge;
      const i = row + px * 4;
      if (skin === 'glass' && v <= 0.6) {
        const k = Math.min(1, u * 1.3);
        data[i] = 255;
        data[i + 1] = 214 - 118 * k;
        data[i + 2] = 130 - 10 * k + (k > 0.6 ? 60 * (k - 0.6) : 0);
      } else {
        data[i] = c[0];
        data[i + 1] = c[1];
        data[i + 2] = c[2];
      }
      data[i + 3] = 255 * Math.min(1, v * 60);
    }
  }
  f.ctx.putImageData(f.image, 0, 0);
}

// すべての炎を 1 つの時計で動かす
const live = new Set<Live>();
let timer: number | null = null;
let clock = 0;
const FPS = 12;
const SPEED = 2.1;
function tick() {
  if (document.hidden) return;
  const skin = document.documentElement.dataset.skin ?? 'mono';
  for (const f of live) if (f.visible) draw(f, clock, skin);
  clock += (1 / FPS) * SPEED;
}
function start() {
  if (timer !== null || live.size === 0) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    tick();
    return;
  }
  timer = window.setInterval(tick, 1000 / FPS);
}
function stop() {
  if (timer !== null && live.size === 0) {
    window.clearInterval(timer);
    timer = null;
  }
}

/** level: 0 = 炎なし、1〜3 = 弱・中・強 */
export function Flame({ level, children, className, short }: { level: number; children: ReactNode; className?: string; short?: boolean }) {
  const wrap = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const on = useSyncExternalStore(subscribeFlames, () => flamesOn);
  const lv = on ? Math.max(0, Math.min(3, Math.round(level))) : 0;

  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv || lv <= 0) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const f: Live = { canvas: cv, ctx, w: 0, th: 0, level: lv, tail: short ? 0.3 : 1, maxH: Infinity, seed: Math.random() * 100, visible: true, W: 0, H: 0, pw: 0, ph: 0, image: null };
    const measure = () => {
      const w = el.offsetWidth;
      const th = el.offsetHeight * 0.9;
      // 上部バーの中では、画面の上端までの高さに収める
      const maxH = short ? Math.max(th + 12, Math.floor(el.getBoundingClientRect().bottom + 4)) : Infinity;
      if (w === f.w && th === f.th && maxH === f.maxH) return;
      f.maxH = maxH;
      f.w = w;
      f.th = th;
      layout(f);
      draw(f, clock, document.documentElement.dataset.skin ?? 'mono');
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const io = new IntersectionObserver((es) => {
      f.visible = es[es.length - 1].isIntersecting;
    });
    io.observe(el);
    live.add(f);
    start();
    return () => {
      ro.disconnect();
      io.disconnect();
      live.delete(f);
      stop();
    };
  }, [lv, short]);

  return (
    <span ref={wrap} className={`flame${lv > 0 ? ` lit h${lv}` : ''}${className ? ` ${className}` : ''}`}>
      {lv > 0 && <canvas ref={canvas} className="flame-canvas" aria-hidden="true" />}
      {children}
    </span>
  );
}
