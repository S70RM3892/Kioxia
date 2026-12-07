/** 意見を送るシート。どの画面からでも開ける */
import { useEffect, useState } from 'react';
import { CONTEXT_SEP, FEEDBACK_KINDS, savedFeedbackName, sendFeedback, type FeedbackKind } from '../lib/feedback';

export function FeedbackSheet({ screen, context, onClose }: { screen: string; context?: string; onClose: () => void }) {
  const [kind, setKind] = useState<FeedbackKind>(context ? 'bug' : 'hard');
  const [message, setMessage] = useState('');
  const [name, setName] = useState(savedFeedbackName);
  const [state, setState] = useState<'edit' | 'sending' | 'sent' | 'queued'>('edit');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 「選択肢がおかしい」は、選択肢の情報が付いている（問題から開いた）ときだけ出す
  const hasChoices = !!context?.includes(CONTEXT_SEP);
  const kinds = (Object.keys(FEEDBACK_KINDS) as FeedbackKind[]).filter((k) => k !== 'choices' || hasChoices);
  const submit = async () => {
    setState('sending');
    setState(await sendFeedback({ kind, message, name, screen, context }));
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      {/* 学習画面のキー操作・スワイプに伝わらないよう、ここで止める */}
      <div
        className="sheet feedback"
        role="dialog"
        aria-modal="true"
        aria-label="意見を送る"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {state === 'sent' || state === 'queued' ? (
          <div className="feedback-done" role="status">
            <h2>{state === 'sent' ? '送りました' : '送信待ちにしました'}</h2>
            <p className="muted">
              {state === 'sent' ? 'ありがとう。直す材料にします。' : '今は送れなかったので、この端末に残しました。次に開いたときに送ります。'}
            </p>
            <button className="btn primary big" onClick={onClose}>
              閉じる
            </button>
          </div>
        ) : (
          <>
            <h2>意見を送る</h2>
            <p className="muted small">遠慮なく文句を書いてください。作った人だけが読みます。</p>
            {context && <p className="feedback-context small">この問題について: {context.split(CONTEXT_SEP)[0]}</p>}
            <div className="feedback-kinds" role="radiogroup" aria-label="種類">
              {kinds.map((k) => (
                <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'kind on' : 'kind'} onClick={() => setKind(k)}>
                  {FEEDBACK_KINDS[k]}
                </button>
              ))}
            </div>
            <textarea
              className="input"
              rows={5}
              maxLength={2000}
              placeholder={kind === 'choices' ? 'どの選択肢が、どうおかしいか（書かなくても送れる）' : 'どこが、どう気に入らないか'}
              aria-label="内容"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <input className="input" maxLength={40} placeholder="名前（なくてもいい）" aria-label="名前" value={name} onChange={(e) => setName(e.target.value)} />
            <p className="muted small">
              内容・名前のほか、開いていた画面、スキン、ブラウザの種類が送られます。{hasChoices && 'この問題で出ていた選択肢・正解・例文も一緒に送られます。'}
            </p>
            <div className="row gap sheet-actions">
              <button className="btn" onClick={onClose}>
                やめる
              </button>
              <button className="btn primary grow" onClick={() => void submit()} disabled={(!message.trim() && kind !== 'choices') || state === 'sending'}>
                {state === 'sending' ? '送信中…' : '送る'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
