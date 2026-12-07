/**
 * 初回の案内（3 枚まで、いつでも飛ばせる）。
 */
import { useState } from 'react';
import { PresetPicker } from '../components/PresetPicker';
import type { Settings } from '../db/types';

const PAGES = [
  {
    title: '4 つの出題形式',
    body: [
      '英→日: 英単語の意味を選ぶ。多義語は語義ごとに 1 枚ずつ。',
      '覚えた語義の復習は、日→英・穴埋め・リスニング と形式を変えて出ます。',
      '何度か正解した多義語は「文脈で選ぶ」（例文の中での意味）になります。',
    ],
  },
  {
    title: '先に思い出す',
    body: [
      '選択肢を見る前に、まず頭の中で答えを思い出してください。',
      '思い出す一手間で記憶に残ります。設定で OFF にもできます。',
      '解答後は カードを右スワイプ＝簡単、左スワイプ＝難しかった、タップ＝次へ。',
    ],
  },
  {
    title: 'いつ始めても、いつやめても',
    body: [
      '学習は区切りなく続きます。やめたいときに ✕ で閉じれば、解いた分はすべて記録済みです。',
      '1 日の新しい語義の目安は 20（設定で変更可）。超えても止まりません。復習は忘れかけた頃に自動で出ます。',
      '知っている語は「仕分け」でまとめて飛ばせます（確認問題あり）。',
      '夜の区切りを設定すると、その後は新しい語を勧めません。',
    ],
  },
];

export default function Onboarding({ onDone, settings, onPreset }: { onDone: () => void; settings?: Partial<Settings>; onPreset?: (patch: Partial<Settings>) => void }) {
  const [i, setI] = useState(0);
  // 0 枚目は「どう使うか」を選ぶ（選ばなくても進める）
  const pick = !!(settings && onPreset);
  const total = PAGES.length + (pick ? 1 : 0);
  const p = PAGES[pick ? i - 1 : i];
  const last = i === total - 1;
  return (
    <div className="onboarding" role="dialog" aria-modal="true" aria-label="はじめに">
      <div className="onboarding-top">
        <span className="muted small">
          {i + 1} / {total}
        </span>
        <button className="btn ghost" onClick={onDone}>
          スキップ
        </button>
      </div>
      <div className="onboarding-body">
        {!p ? (
          <>
            <h2>どう使う？</h2>
            <p className="muted">近いものを 1 つ選ぶと、設定がまとめて決まる。選ばなくても始められるし、あとで設定から変えられる。</p>
            <PresetPicker settings={settings!} onPick={onPreset!} />
          </>
        ) : (
          <>
            <h2>{p.title}</h2>
            <ul>
              {p.body.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="dock">
        <div className="row gap">
          {i > 0 && (
            <button className="btn big" onClick={() => setI(i - 1)}>
              戻る
            </button>
          )}
          <button className="btn primary big grow" onClick={() => (last ? onDone() : setI(i + 1))}>
            {last ? 'はじめる' : '次へ'}
          </button>
        </div>
      </div>
    </div>
  );
}
