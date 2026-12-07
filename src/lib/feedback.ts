/**
 * 意見（文句・要望・不具合）の送信。サインイン不要。supabase-js は読み込まず、REST に直接送る。
 * 送れなかった分は端末に残し、次に開いたときに送り直す。
 */
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../sync/config';
import { BUILTIN_DATA_VERSION } from '../data/version';

export type FeedbackKind = 'choices' | 'bug' | 'hard' | 'want' | 'other';
export const FEEDBACK_KINDS: Record<FeedbackKind, string> = {
  // 学習中の問題から開いたときだけ選べる。文章なしでも送れる（出ていた選択肢と正解が一緒に届く）
  choices: '選択肢がおかしい',
  bug: 'おかしい・動かない',
  hard: '使いにくい',
  want: 'こうしてほしい',
  other: 'その他',
};

export interface FeedbackInput {
  kind: FeedbackKind;
  message: string;
  name?: string;
  /** どの画面から送ったか */
  screen?: string;
  /** 学習中なら、そのときの問題（見出し語・語義・形式 ‖ 出ていた選択肢・正解・例文） */
  context?: string;
}

type Row = Record<string, string | null>;
const QUEUE_KEY = 'feedbackQueue';
const NAME_KEY = 'feedbackName';

/** 問題の情報のうち、画面に見せる短い部分（見出し語・語義・形式） */
export const CONTEXT_SEP = ' ‖ ';

export function savedFeedbackName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function toRow(input: FeedbackInput, env: { skin?: string; userAgent?: string } = {}): Row {
  const cut = (s: string | undefined, n: number) => (s && s.trim() ? s.trim().slice(0, n) : null);
  return {
    kind: input.kind,
    // 「選択肢がおかしい」は文章なしで送れる（サーバーは空の内容を受け付けないので決まり文句を入れる）
    message: input.message.trim().slice(0, 2000) || (input.kind === 'choices' ? '（選択肢がおかしい）' : ''),
    name: cut(input.name, 40),
    screen: cut(input.screen, 40),
    context: cut(input.context, 600),
    skin: cut(env.skin, 20),
    app_version: `data ${BUILTIN_DATA_VERSION}`,
    user_agent: cut(env.userAgent, 300),
  };
}

async function post(row: Row): Promise<void> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/feedback`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

function readQueue(): Row[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as Row[];
  } catch {
    return [];
  }
}
function writeQueue(q: Row[]) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-20)));
  } catch {
    /* 保存できなくても続ける */
  }
}

/** 送る。送れなければ端末に残して 'queued' を返す（次に開いたときに送り直す） */
export async function sendFeedback(input: FeedbackInput): Promise<'sent' | 'queued'> {
  if (!input.message.trim() && input.kind !== 'choices') throw new Error('empty');
  try {
    localStorage.setItem(NAME_KEY, input.name?.trim() ?? '');
  } catch {
    /* 名前を覚えられなくても続ける */
  }
  const row = toRow(input, { skin: document.documentElement.dataset.skin, userAgent: navigator.userAgent });
  try {
    await post(row);
    return 'sent';
  } catch {
    writeQueue([...readQueue(), row]);
    return 'queued';
  }
}

/** 送れずに残っていた分を送り直す */
export async function flushFeedback(): Promise<void> {
  const q = readQueue();
  if (!q.length) return;
  const rest: Row[] = [];
  for (const row of q) {
    try {
      await post(row);
    } catch {
      rest.push(row);
    }
  }
  writeQueue(rest);
}
