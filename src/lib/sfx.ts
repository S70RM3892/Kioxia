/**
 * 正解・不正解の効果音。音源ファイルは持たず、その場で合成する（オフラインでも鳴る）。
 * スキンごとに音色を変える:
 * - モノ: 正解 = 連打して斬る音（短い斬撃を 4 回刻んで、最後に強く切る。昔のゲーム機風）／不正解 = 空振りの低い 2 音
 * - ベントー: 正解 = 木琴の明るい 2 音／不正解 = 木を叩く低い 2 音
 * - グラス: 正解 = ガラスの鈴が上へ広がる／不正解 = 低くにごった響きが沈む
 * 音の出力は利用者の操作（解答のタップ）の中から呼ぶこと（ブラウザの自動再生制限のため）。
 */
import type { Skin } from '../db/types';

export type SfxKind = 'correct' | 'wrong';

let ctx: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;

export function sfxSupported(): boolean {
  return typeof window !== 'undefined' && ('AudioContext' in window || 'webkitAudioContext' in window);
}

function audio(): AudioContext | null {
  if (!sfxSupported()) return null;
  if (!ctx) {
    const C = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new C();
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

function noise(ac: AudioContext): AudioBuffer {
  if (!noiseBuf) {
    noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}

interface Out {
  ac: AudioContext;
  dest: AudioNode;
  t: number;
}

/** 音程のある 1 音。freqTo を渡すと音程を滑らせる */
function tone(o: Out, type: OscillatorType, freq: number, at: number, dur: number, gain: number, freqTo?: number, attack = 0.004) {
  const osc = o.ac.createOscillator();
  const g = o.ac.createGain();
  const t0 = o.t + at;
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (freqTo) osc.frequency.exponentialRampToValueAtTime(freqTo, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(o.dest);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

/** 帯域を絞ったノイズ。from → to へ帯域を動かす（風切り・打撃の成分） */
function sweep(o: Out, kind: BiquadFilterType, from: number, to: number, at: number, dur: number, gain: number, q = 1.2) {
  const src = o.ac.createBufferSource();
  const f = o.ac.createBiquadFilter();
  const g = o.ac.createGain();
  const t0 = o.t + at;
  src.buffer = noise(o.ac);
  f.type = kind;
  f.Q.value = q;
  f.frequency.setValueAtTime(from, t0);
  f.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + Math.min(0.012, dur / 4));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f).connect(g).connect(o.dest);
  src.start(t0, Math.random() * 0.5);
  src.stop(t0 + dur + 0.02);
}

const SOUNDS: Record<Skin, Record<SfxKind, (o: Out) => void>> = {
  mono: {
    correct: (o) => {
      // 「ズバババッ」: 1 回の斬撃ではなく、ごく短い斬撃を連打して最後に強く切る（昔のゲーム機風の矩形波 + ノイズ）。
      // 通常の「バシッ」より長いことが、特別な一撃に聞こえる理由
      const STEP = 0.046;
      for (let k = 0; k < 4; k++) {
        const at = k * STEP;
        const g = 0.45 + k * 0.1;
        sweep(o, 'highpass', 6500, 3200, at, 0.034, g, 0.7); // 刻むノイズ
        tone(o, 'square', 1900 - k * 120, at, 0.036, 0.16, 520, 0.002); // 高い所から落ちる矩形波
      }
      // とどめ: 長めに尾を引くノイズと、低い矩形波の手応え
      const end = 4 * STEP;
      sweep(o, 'highpass', 7000, 1400, end, 0.2, 1.0, 0.7);
      sweep(o, 'bandpass', 2400, 500, end, 0.16, 0.5, 1.5);
      tone(o, 'square', 1500, end, 0.12, 0.2, 180, 0.002);
      tone(o, 'square', 150, end, 0.14, 0.3, 55, 0.002);
    },
    wrong: (o) => {
      // 空振り: 低い矩形波が 2 回、短く下がる（ノイズの刻みは入れず、正解との差をはっきりさせる）
      tone(o, 'square', 220, 0, 0.09, 0.28, 110, 0.002);
      tone(o, 'square', 165, 0.11, 0.16, 0.28, 62, 0.002);
      sweep(o, 'lowpass', 500, 150, 0.11, 0.12, 0.35);
    },
  },
  bento: {
    correct: (o) => {
      // 木琴: 基音 + 4 倍音がすぐ消える。ド → ソ
      for (const [f, at] of [[1046.5, 0], [1568, 0.09]] as const) {
        tone(o, 'sine', f, at, 0.32, 0.5);
        tone(o, 'sine', f * 4, at, 0.07, 0.12);
        sweep(o, 'bandpass', 3000, 2000, at, 0.02, 0.15);
      }
    },
    wrong: (o) => {
      // 木を叩く低い 2 音（下がる）
      for (const [f, at] of [[311, 0], [233, 0.12]] as const) {
        tone(o, 'sine', f, at, 0.18, 0.6);
        tone(o, 'triangle', f * 2.76, at, 0.05, 0.12);
        sweep(o, 'bandpass', 900, 500, at, 0.03, 0.2);
      }
    },
  },
  glass: {
    correct: (o) => {
      // ガラスの鈴: 長く残る正弦波が上へ広がる
      [1318.5, 1661.2, 1975.5, 2637].forEach((f, i) => {
        tone(o, 'sine', f, i * 0.055, 0.9 - i * 0.1, 0.22);
        tone(o, 'sine', f * 2.01, i * 0.055, 0.35, 0.05);
      });
      sweep(o, 'highpass', 9000, 6000, 0, 0.25, 0.05);
    },
    wrong: (o) => {
      // 低くにごった響きが沈む（半音でぶつけてうならせる）
      tone(o, 'sine', 392, 0, 0.6, 0.3, 311, 0.02);
      tone(o, 'sine', 415.3, 0, 0.6, 0.22, 329.6, 0.02);
      tone(o, 'triangle', 196, 0.02, 0.5, 0.18, 155.6, 0.03);
    },
  },
};

/** volume: 0〜1 */
export function playSfx(kind: SfxKind, skin: Skin, volume = 0.6): void {
  const ac = audio();
  if (!ac || volume <= 0) return;
  try {
    const master = ac.createGain();
    master.gain.value = Math.min(1, volume) * 1.3;
    // 音が重なっても割れないようにする
    const comp = ac.createDynamicsCompressor();
    master.connect(comp).connect(ac.destination);
    SOUNDS[skin][kind]({ ac, dest: master, t: ac.currentTime + 0.005 });
    window.setTimeout(() => master.disconnect(), 1500);
  } catch {
    // 音が出せなくても学習は続ける
  }
}
