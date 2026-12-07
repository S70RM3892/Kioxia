/**
 * 英語の読み上げ（Web Speech API）。使えない環境では何もしない（エラーも出さない）。
 */
import { plainExample } from './example';

export function speechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

let cachedVoice: SpeechSynthesisVoice | null | undefined;

/** 声の良さの目安: en-US、端末内蔵より高品質とされる名前、を優先 */
export function rankVoice(v: Pick<SpeechSynthesisVoice, 'lang' | 'name' | 'localService'>): number {
  const lang = v.lang.replace('_', '-').toLowerCase();
  let score = 0;
  if (lang === 'en-us') score += 100;
  else if (lang.startsWith('en-')) score += 60;
  else if (lang.startsWith('en')) score += 50;
  else return -1;
  if (/natural|neural|premium|enhanced/i.test(v.name)) score += 30;
  if (/google/i.test(v.name)) score += 20;
  if (/samantha|aaron|ava|allison|zoe|evan|nathan/i.test(v.name)) score += 15;
  if (v.localService) score += 5; // オフラインでも使える
  return score;
}

export function pickVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const v of voices) {
    const s = rankVoice(v);
    if (s > bestScore) {
      best = v;
      bestScore = s;
    }
  }
  return best;
}

function voice(): SpeechSynthesisVoice | null {
  if (cachedVoice) return cachedVoice;
  const vs = window.speechSynthesis.getVoices();
  if (vs.length) cachedVoice = pickVoice(vs);
  return cachedVoice ?? null;
}

if (speechSupported()) {
  try {
    window.speechSynthesis.addEventListener?.('voiceschanged', () => {
      cachedVoice = undefined;
    });
  } catch {
    /* 古いブラウザ */
  }
}

/** 読み上げ回数（動作確認用） */
export let speakCount = 0;

/** 読み上げる。{{ }} の印は取り除く。使えなければ何もしない */
export function speak(text: string | undefined, rate = 1): void {
  if (!text || !speechSupported()) return;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(plainExample(text));
    const v = voice();
    if (v) u.voice = v;
    u.lang = v?.lang ?? 'en-US';
    u.rate = Math.min(1.4, Math.max(0.6, rate));
    synth.speak(u);
    speakCount++;
    (window as unknown as { __speakCount?: number }).__speakCount = speakCount;
  } catch {
    /* 音声が使えなくても学習は続けられる */
  }
}

export function stopSpeaking(): void {
  if (!speechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* noop */
  }
}

// ---------------- 待てる読み上げ（聞き流し用） ----------------

export type SpeechLang = 'en-US' | 'ja-JP';

/** 日本語の声の良さの目安 */
export function rankJaVoice(v: Pick<SpeechSynthesisVoice, 'lang' | 'name' | 'localService'>): number {
  const lang = v.lang.replace('_', '-').toLowerCase();
  if (!lang.startsWith('ja')) return -1;
  let score = 100;
  if (/natural|neural|premium|enhanced/i.test(v.name)) score += 30;
  if (/google/i.test(v.name)) score += 20;
  if (/kyoko|otoya|nanami|haruka/i.test(v.name)) score += 15;
  if (v.localService) score += 5;
  return score;
}

let cachedJaVoice: SpeechSynthesisVoice | null | undefined;
if (speechSupported()) {
  try {
    window.speechSynthesis.addEventListener?.('voiceschanged', () => {
      cachedJaVoice = undefined;
    });
  } catch {
    /* 古いブラウザ */
  }
}

function jaVoice(): SpeechSynthesisVoice | null {
  if (cachedJaVoice) return cachedJaVoice;
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const v of window.speechSynthesis.getVoices()) {
    const s = rankJaVoice(v);
    if (s > bestScore) {
      best = v;
      bestScore = s;
    }
  }
  if (best) cachedJaVoice = best;
  return best;
}

export type SpeakResult = 'end' | 'error' | 'timeout' | 'cancelled';

/** いま待っている読み上げを終わらせる関数（cancelSpeech で即座に解決する） */
let settleCurrent: ((r: SpeakResult) => void) | null = null;

/**
 * 読み上げが終わるまで待てる版。終わり・エラー・取り消しのどれでも解決する（拒否はしない）。
 * 声がない環境や onend が来ないブラウザでも止まらないよう、文の長さから見積もった時間で打ち切る。
 */
export function speakAsync(text: string, opts: { lang?: SpeechLang; rate?: number; timeoutMs?: number } = {}): Promise<SpeakResult> {
  const lang = opts.lang ?? 'en-US';
  const rate = Math.min(1.6, Math.max(0.5, opts.rate ?? 1));
  const clean = text.trim();
  // 先に待っている読み上げがあれば取り消し扱いで終わらせる
  settleCurrent?.('cancelled');
  if (!clean || !speechSupported()) return Promise.resolve('error');
  // 見積もり: 英語は 1 字 ~70ms、日本語は 1 字 ~160ms（速さで割る）＋余裕
  const perChar = lang === 'ja-JP' ? 160 : 70;
  const limit = opts.timeoutMs ?? Math.round(2500 + ([...clean].length * perChar * 1.5) / rate);
  return new Promise<SpeakResult>((resolve) => {
    let done = false;
    let timer = 0;
    const settle = (r: SpeakResult) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      if (settleCurrent === settle) settleCurrent = null;
      resolve(r);
    };
    settleCurrent = settle;
    timer = window.setTimeout(() => {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* noop */
      }
      settle('timeout');
    }, limit);
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(clean);
      const v = lang === 'ja-JP' ? jaVoice() : voice();
      if (v) u.voice = v;
      u.lang = v?.lang ?? lang;
      u.rate = rate;
      u.onend = () => settle('end');
      u.onerror = (e) => settle((e as SpeechSynthesisErrorEvent).error === 'interrupted' || (e as SpeechSynthesisErrorEvent).error === 'canceled' ? 'cancelled' : 'error');
      // 一時停止したまま（バックグラウンドから戻った直後など）だと話さないので再開しておく
      if (synth.paused) synth.resume();
      synth.speak(u);
      speakCount++;
      (window as unknown as { __speakCount?: number }).__speakCount = speakCount;
    } catch {
      settle('error');
    }
  });
}

/** 読み上げを止め、待っている speakAsync をすぐに解決する */
export function cancelSpeech(): void {
  settleCurrent?.('cancelled');
  stopSpeaking();
}
