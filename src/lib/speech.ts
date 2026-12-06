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
