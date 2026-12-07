/**
 * 設定のプリセット（「こんな人用」）。押すと関係する設定をまとめて切り替える。
 * 入試日・見た目・音量・同期には触らない。
 */
import type { Settings } from '../db/types';

export interface Preset {
  id: string;
  label: string;
  /** 誰向けか（1 行） */
  who: string;
  /** 何が変わるか（1 行） */
  what: string;
  patch: Partial<Settings>;
}

export const PRESETS: Preset[] = [
  {
    id: 'kijutsu',
    label: '国公立二次・記述',
    who: '和訳と英作文で点を取りたい（京大・阪大・東大など）',
    what: '先に思い出す・日→英と穴埋めを多めに・自己判定も使う・新しい語義 25 / 日',
    patch: {
      quizModes: ['en2ja', 'ja2en', 'cloze'],
      recallFirst: true,
      answerStyles: ['ja4', 'self'],
      stage: 'all',
      dailyNewLimit: 25,
      desiredRetention: 0.9,
      autoAdvanceMs: 900,
      audioOnly: false,
    },
  },
  {
    id: 'kyotsu',
    label: '共通テスト重視',
    who: 'まず共通テストの読解とリスニングを固めたい',
    what: '共テの範囲・リスニングあり・4 択で速く回す・新しい語義 20 / 日',
    patch: {
      quizModes: ['en2ja', 'ja2en', 'cloze', 'listen'],
      recallFirst: true,
      answerStyles: ['ja4'],
      stage: 'kyotsu',
      dailyNewLimit: 20,
      desiredRetention: 0.9,
      autoAdvanceMs: 900,
      audioOnly: false,
    },
  },
  {
    id: 'kiso',
    label: '基礎から',
    who: '英語が苦手。易しい語を確実に覚えたい',
    what: '共テの範囲・英→日と穴埋めだけ・新しい語義 10 / 日（復習が溜まらない量）',
    patch: {
      quizModes: ['en2ja', 'cloze'],
      recallFirst: true,
      answerStyles: ['ja4'],
      stage: 'kyotsu',
      dailyNewLimit: 10,
      desiredRetention: 0.9,
      autoAdvanceMs: 1200,
      audioOnly: false,
    },
  },
  {
    id: 'sukima',
    label: 'スキマ時間',
    who: '電車や休み時間に、片手で短く回したい',
    what: '音なし・すぐ次へ進む・英→日と日→英の 4 択・新しい語義 15 / 日',
    patch: {
      quizModes: ['en2ja', 'ja2en'],
      recallFirst: false,
      answerStyles: ['ja4'],
      stage: 'all',
      dailyNewLimit: 15,
      desiredRetention: 0.9,
      autoAdvanceMs: 500,
      audioOnly: false,
      autoPlay: false,
    },
  },
];

const same = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b) ? a.length === b.length && [...a].sort().join() === [...b].sort().join() : a === b;

/** いまの設定がそのプリセットどおりか（あとから 1 つでも変えたら外れる） */
export function matchesPreset(settings: Partial<Settings>, preset: Preset): boolean {
  return Object.entries(preset.patch).every(([k, v]) => same((settings as Record<string, unknown>)[k], v));
}

export function activePreset(settings: Partial<Settings>): Preset | null {
  return PRESETS.find((p) => matchesPreset(settings, p)) ?? null;
}
