import { PresetPicker } from '../components/PresetPicker';
import { playSfx, sfxSupported } from '../lib/sfx';
import { lazy, Suspense, useEffect, useState } from 'react';
import { ALL_MODES, ALL_STYLES, MODE_LABELS, quizModesOf, STYLE_LABELS, type AnswerStyle, type Settings, LAYOUT_LABELS, MIX_HELP, MIX_LABELS, type StudyMix, SKIN_HELP, SKIN_LABELS, skinOf, type ChoiceLayout, type Skin } from '../db/types';
import { exportAll, getPaceInputs, importAll, type PaceInputs } from '../db/repo';
import { PHASE_LABELS, suggestPace, FINISH_BEFORE_DAYS } from '../lib/pace';
import { speak, speechSupported } from '../lib/speech';

const SyncPanel = lazy(() => import('./SyncPanel'));

const STYLE_HELP: Record<AnswerStyle, string> = {
  ja4: '日本語の意味を4つから選ぶ（いつも使えます）',
  self: '思い出してから答えを見て「覚えてた／忘れてた」を自分でつける。選択肢を読まないので速い',
  kanji: '意味の核を表す短い漢字ラベル（1〜3文字）を4つから選ぶ',
  binary: '核と対になる語の二択。覚えはじめ・まだ若いカードだけ（定着したカードは他の方式に回ります）',
  paraphrase: 'やさしい英語の言い換えを4つから選ぶ（問題に日本語を出しません）',
  judge: '本物の例文か誤用の文かを見て「意味が通る？」に ○／× で答える',
  emoji: '意味を表す絵文字を4つから選ぶ。絵文字で表せる語義はわずかなので、出るのはまれです',
};

export default function SettingsScreen({
  settings,
  onChange,
  onShowOnboarding, onFeedback }: {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onShowOnboarding: () => void;
  onFeedback: () => void;
}) {
  const styles = settings.answerStyles ?? ['ja4'];
  const modes = quizModesOf(settings);
  const [msg, setMsg] = useState<string | null>(null);
  const [advanceText, setAdvanceText] = useState(() => String(settings.autoAdvanceMs / 1000));
  // 入試日からの提案に使う数（未学習の語義・復習の量）。入試日を決めているときだけ読む
  const [pace, setPace] = useState<PaceInputs | null>(null);
  const examDate = settings.examDate ?? '';
  useEffect(() => {
    if (!examDate) {
      setPace(null);
      return;
    }
    let alive = true;
    getPaceInputs(settings.stage).then((p) => alive && setPace(p));
    return () => {
      alive = false;
    };
  }, [examDate, settings.stage]);
  const suggestion = pace && examDate ? suggestPace({ examDate, ...pace, now: Date.now() }) : null;
  const suggestionApplied =
    !!suggestion && suggestion.dailyNew === settings.dailyNewLimit && Math.abs(suggestion.retention - settings.desiredRetention) < 0.005;

  const doExport = async () => {
    const data = await exportAll();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    const d = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = `tango-dojo-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setMsg('書き出しました');
  };

  const doImport = async (f: File | undefined) => {
    if (!f) return;
    try {
      const r = await importAll(JSON.parse(await f.text()));
      setMsg(`読み込みました（${r.upserted} 件を更新）。再読み込みで反映されます。`);
    } catch (e) {
      setMsg(`読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="screen settings">
      <h2>設定</h2>
      <section className="group">
        <h3>おすすめ設定</h3>
        <p className="muted small">自分に近いものを選ぶと、下の「学習の計画」「出題」「音声」の関係する項目がまとめて切り替わる。あとから個別に変えてよい。</p>
        <PresetPicker settings={settings} onPick={onChange} />
      </section>
      <section className="group">
      <h3>学習の計画</h3>

      <label className="field">
        <span>入試日（任意）</span>
        <input
          className="input"
          type="date"
          value={examDate}
          onChange={(e) => onChange({ examDate: e.target.value })}
        />
        <span className="muted small">決めると、ホームに残り日数を出し、1 日の量と目標正答率を提案します</span>
      </label>
      {examDate && (
        <div className="field" aria-live="polite">
          {!pace ? (
            <span className="muted small">計算中…</span>
          ) : !suggestion ? (
            <span className="muted small">入試日が過ぎているか、日付を読めません。</span>
          ) : (
            <>
              <span>
                提案（{PHASE_LABELS[suggestion.phase]}・あと {suggestion.daysLeft} 日）: 新しい語義 <strong>{suggestion.dailyNew}</strong> / 日・目標正答率{' '}
                <strong>{Math.round(suggestion.retention * 100)}%</strong>
              </span>
              <span className="muted small">
                {suggestion.phase === 'final'
                  ? `入試まで ${FINISH_BEFORE_DAYS} 日を切ったので、新しい語義は止めて復習に絞り、目標を高めにします。`
                  : `未学習の語義 ${pace.unlearned}（いまの範囲）を、入試の ${FINISH_BEFORE_DAYS} 日前まで（あと ${suggestion.daysToFinish} 日）に終える量です。`}
                {` 1 日の解答の見込み: 約 ${suggestion.estimatedAnswers} 問（いまの復習 約 ${Math.round(pace.reviewsPerDay)} 問/日を含む）。`}
                {suggestion.heavy && '量が多いので、目標正答率を少し下げて復習を減らしています。'}
              </span>
              <button
                className="btn"
                disabled={suggestionApplied}
                onClick={() => onChange({ dailyNewLimit: suggestion.dailyNew, desiredRetention: suggestion.retention })}
              >
                {suggestionApplied ? '提案どおりです' : 'この提案にする'}
              </button>
            </>
          )}
        </div>
      )}

      <label className="field">
        <span>
          目標正答率（定着率）: <strong>{Math.round(settings.desiredRetention * 100)}%</strong>
        </span>
        <input
          type="range"
          min={0.8}
          max={0.97}
          step={0.01}
          value={settings.desiredRetention}
          onChange={(e) => onChange({ desiredRetention: Number(e.target.value) })}
        />
        <span className="muted small">高いほど復習が増えます（既定 90%）</span>
      </label>

      <label className="field">
        <span>1 日の目安: 新しい語義（英→日の新規カード）</span>
        <input
          className="input"
          type="number"
          min={0}
          value={settings.dailyNewLimit}
          onChange={(e) => {
            const n = Math.max(0, Math.floor(Number(e.target.value) || 0));
            onChange({ dailyNewLimit: n });
          }}
        />
        <span className="muted small">目安です。この数で学習は止まりません（超えたときに学習画面で一度だけ知らせます）。0 にすると復習だけになります</span>
      </label>

      <div className="field">
        <span>学習の配分</span>
        <div className="segmented" role="radiogroup" aria-label="学習の配分">
          {(Object.keys(MIX_LABELS) as StudyMix[]).map((k) => (
            <button
              key={k}
              role="radio"
              aria-checked={(settings.studyMix ?? 'balanced') === k}
              className={(settings.studyMix ?? 'balanced') === k ? 'seg on' : 'seg'}
              onClick={() => onChange({ studyMix: k })}
            >
              {MIX_LABELS[k]}
            </button>
          ))}
        </div>
        <span className="muted small">{MIX_HELP[settings.studyMix ?? 'balanced']}</span>
      </div>

      <label className="field">
        <span>夜の区切り</span>
        <input
          className="input"
          type="time"
          value={settings.nightCutoff}
          onChange={(e) => onChange({ nightCutoff: e.target.value })}
        />
        <span className="muted small">
          この時刻を過ぎたら、ホームは新しい語を勧めず「今日はここまで」と表示します（復習はできます）。空欄で無効。
        </span>
      </label>
      {settings.nightCutoff && (
        <button className="btn ghost small" onClick={() => onChange({ nightCutoff: '' })}>
          夜の区切りを無効にする
        </button>
      )}

      </section>
      <section className="group">
      <h3>出題</h3>
      <fieldset className="quiz-modes">
        <legend>出す形式</legend>
        <div className="chip-row">
          {ALL_MODES.map((m) => {
            const on = modes.includes(m);
            const blocked = m === 'listen' && !speechSupported();
            return (
              <label key={m} className={on && !blocked ? 'chip-check on' : 'chip-check'}>
                <input
                  type="checkbox"
                  checked={on && !blocked}
                  disabled={blocked || (on && modes.length === 1)}
                  onChange={(e) =>
                    onChange({ quizModes: ALL_MODES.filter((x) => (x === m ? e.target.checked : modes.includes(x))), noListen: false })
                  }
                />
                {MODE_LABELS[m]}
              </label>
            );
          })}
        </div>
        <span className="muted small">
          選んだ形式だけで出します（日→英だけ、なども可）。新しい語義も復習も、選んだ形式を順番に回します。最低 1 つは必要です
          {!speechSupported() && '。この端末は読み上げが使えないのでリスニングは出ません'}
        </span>
      </fieldset>

      <label className="toggle">
        <input
          type="checkbox"
          checked={settings.recallFirst}
          onChange={(e) => onChange({ recallFirst: e.target.checked })}
        />
        <span>
          先に思い出す
          <span className="muted small block">選択肢を見る前に、まず自力で思い出す</span>
        </span>
      </label>

      <label className="toggle">
        <input type="checkbox" checked={settings.instantNext === true} onChange={(e) => onChange({ instantNext: e.target.checked })} />
        <span>
          正解したらすぐ次へ
          <span className="muted small block">正解の画面を出さずに次の問題へ進みます。間違えたときは今までどおり答えと解説が出ます</span>
        </span>
      </label>

      <label className="field" style={settings.instantNext ? { opacity: 0.5 } : undefined}>
        <span>正解したら自動で次へ</span>
        <span className="num-row">
          <input
            className="input num"
            type="number"
            inputMode="decimal"
            min={0}
            max={10}
            step={0.1}
            value={advanceText}
            onChange={(e) => {
              setAdvanceText(e.target.value);
              const sec = Number(e.target.value);
              if (e.target.value !== '' && Number.isFinite(sec)) onChange({ autoAdvanceMs: Math.round(Math.min(10, Math.max(0, sec)) * 1000) });
            }}
            onBlur={() => setAdvanceText(String(settings.autoAdvanceMs / 1000))}
          />
          <span>秒後（0 = 自動で進まない）</span>
        </span>
        <span className="muted small">画面に触れると止まり、「難しかった」「簡単」を選べます</span>
      </label>

      <label className="toggle">
        <input type="checkbox" checked={settings.contextQuestions === true} onChange={(e) => onChange({ contextQuestions: e.target.checked })} />
        <span>
          多義語の別の意味を選択肢に出す
          <span className="muted small block">
            例文を読んで、同じ単語のどの意味かを選ぶ問題です。切ると、選択肢はほかの単語の意味だけになります
          </span>
        </span>
      </label>

      <label className="toggle">
        <input type="checkbox" checked={settings.rotateGlosses} onChange={(e) => onChange({ rotateGlosses: e.target.checked })} />
        <span>
          訳語を毎回変える
          <span className="muted small block">
            「維持する、保つ」のような意味から毎回 1 つだけを順番に見せます（形で覚えてしまわないように）。解答後は全部表示します
          </span>
        </span>
      </label>

      <label className="toggle">
        <input
          type="checkbox"
          checked={settings.audioOnly && speechSupported()}
          disabled={!speechSupported()}
          onChange={(e) => onChange({ audioOnly: e.target.checked })}
        />
        <span>
          発音のみ
          <span className="muted small block">
            {speechSupported()
              ? '英→日の問題（どの回答方式でも）でつづりを隠し、音だけで出します。解答後につづりを表示。ON の間はリスニング問題を別には出しません'
              : 'この端末・ブラウザでは読み上げが使えないため使えません（つづりを表示して出題します）'}
          </span>
        </span>
      </label>

      <details className="more-settings">
        <summary>英→日の回答方式（{styles.length || 1} 個を使用中）</summary>
      <p className="muted small">
        英→日の問題の出し方。いくつでも選べます。複数選ぶと、そのカードで使えるものを順番に出します（使えるものが無ければ日本語の4択）。
        どの方式も同じカードの別の見せ方で、結果は同じように記録されます。
      </p>
      <fieldset className="answer-styles">
        <legend className="visually-hidden">回答方式</legend>
        {ALL_STYLES.map((st) => (
          <label key={st} className="toggle">
            <input
              type="checkbox"
              checked={styles.includes(st)}
              onChange={(e) =>
                onChange({ answerStyles: e.target.checked ? ALL_STYLES.filter((x) => x === st || styles.includes(x)) : styles.filter((x) => x !== st) })
              }
            />
            <span>
              {STYLE_LABELS[st]}
              <span className="muted small block">{STYLE_HELP[st]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {styles.length === 0 && <p className="muted small">何も選ばないときは日本語の4択で出します。</p>}
      {styles.includes('self') && (
        <label className="field">
          <span>自己判定を続けてよい回数</span>
          <input
            className="input"
            type="number"
            min={1}
            max={10}
            value={settings.selfGradeLimit}
            onChange={(e) => onChange({ selfGradeLimit: Math.max(1, Math.min(10, Number(e.target.value) || 3)) })}
          />
          <span className="muted small">この回数続けて「覚えてた」にしたカードは、次は選択式で確かめます</span>
        </label>
      )}
      </details>
      <p className="muted small">
        日→英・穴埋め・リスニングは、新しい問題としては出ません。英→日で覚えた語義の復習が、回ごとに形式を変えて出ます。初めて見た語義に一発で正解したら、次は約 1 週間後です。
      </p>

      </section>
      <section className="group">
      <h3>音声</h3>
      {speechSupported() ? (
        <>
          <label className="toggle">
            <input type="checkbox" checked={settings.autoPlay} onChange={(e) => onChange({ autoPlay: e.target.checked })} />
            <span>
              自動で読み上げる
              <span className="muted small block">英→日は出題時に、ほかの形式は解答後に見出し語を読み上げます</span>
            </span>
          </label>
          <label className="field">
            <span>
              読み上げの速さ: <strong>{settings.speechRate.toFixed(1)}</strong>
            </span>
            <input
              type="range"
              min={0.6}
              max={1.4}
              step={0.1}
              value={settings.speechRate}
              onChange={(e) => onChange({ speechRate: Number(e.target.value) })}
            />
          </label>
          <div className="row gap">
            <button className="btn" onClick={() => speak('The quick brown fox jumps over the lazy dog.', settings.speechRate)}>
              試しに聞く
            </button>
          </div>
        </>
      ) : (
        <p className="muted small">この端末・ブラウザでは読み上げが使えません（リスニング問題は出ません）。</p>
      )}
      {sfxSupported() && (
        <>
          <label className="toggle">
            <input type="checkbox" checked={!!settings.soundEffects} onChange={(e) => {
              onChange({ soundEffects: e.target.checked });
              if (e.target.checked) playSfx('correct', skinOf(settings), settings.soundVolume ?? 0.6);
            }} />
            <span>
              正解・不正解で音を鳴らす
              <span className="muted small block">
                見た目ごとに音が変わります（モノ: 連続で斬る音、ベントー: 木琴、グラス: ガラスの鈴）。端末が消音だと鳴りません
              </span>
            </span>
          </label>
          {settings.soundEffects && (
            <>
              <label className="field">
                <span>
                  効果音の大きさ: <strong>{Math.round((settings.soundVolume ?? 0.6) * 100)}%</strong>
                </span>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.1}
                  value={settings.soundVolume ?? 0.6}
                  onChange={(e) => onChange({ soundVolume: Number(e.target.value) })}
                />
              </label>
              <div className="row gap">
                <button className="btn" onClick={() => playSfx('correct', skinOf(settings), settings.soundVolume ?? 0.6)}>
                  正解の音
                </button>
                <button className="btn" onClick={() => playSfx('wrong', skinOf(settings), settings.soundVolume ?? 0.6)}>
                  不正解の音
                </button>
              </div>
            </>
          )}
        </>
      )}

      </section>
      <section className="group">
      <h3>見た目</h3>
      <div className="skin-picker" role="radiogroup" aria-label="スキン">
        {(Object.keys(SKIN_LABELS) as Skin[]).map((k) => (
          <button
            key={k}
            role="radio"
            aria-checked={skinOf(settings) === k}
            className={skinOf(settings) === k ? `skin-opt on sw-${k}` : `skin-opt sw-${k}`}
            onClick={() => onChange({ skin: k, theme: k === 'bento' ? 'light' : 'dark' })}
          >
            <span className="skin-swatch" aria-hidden>
              <i />
              <i />
              <i />
            </span>
            <span className="skin-name">{SKIN_LABELS[k]}</span>
          </button>
        ))}
      </div>
      <p className="muted small">{SKIN_HELP[skinOf(settings)]}</p>
      <label className="toggle">
        <input type="checkbox" checked={settings.flames !== false} onChange={(e) => onChange({ flames: e.target.checked })} />
        <span>炎のエフェクト</span>
      </label>
      <p className="muted small">連続正解のときと、ランキング上位 3 人の名前に出る炎。切ると文字だけになる。</p>
      <label className="toggle">
        <input type="checkbox" checked={settings.wrongFlash !== false} onChange={(e) => onChange({ wrongFlash: e.target.checked })} />
        <span>不正解を大きく知らせる</span>
      </label>
      <p className="muted small">間違えたとき、画面の縁が赤く光って中央に「不正解」と出る。切ると下の判定の文字だけになる。</p>
      <div className="field">
        <span>選択肢の並べ方</span>
        <div className="segmented" role="radiogroup" aria-label="選択肢の並べ方">
          {(Object.keys(LAYOUT_LABELS) as ChoiceLayout[]).map((k) => (
            <button
              key={k}
              role="radio"
              aria-checked={(settings.choiceLayout ?? 'auto') === k}
              className={(settings.choiceLayout ?? 'auto') === k ? 'seg on' : 'seg'}
              onClick={() => onChange({ choiceLayout: k })}
            >
              {LAYOUT_LABELS[k]}
            </button>
          ))}
        </div>
        <span className="muted small">おまかせ: 文の選択肢は縦、漢字ラベル・絵文字は 2×2。二択と ○× はいつも横並び</span>
      </div>
      </section>
      <section className="group" id="sync">
      <h3>同期</h3>
      <Suspense fallback={<p className="muted small">読み込み中…</p>}>
        <SyncPanel />
      </Suspense>

      </section>
      <section className="group">
      <h3>データ</h3>
      <div className="row gap">
        <button className="btn" onClick={doExport}>
          JSON で書き出し
        </button>
        <label className="btn file-btn">
          JSON を読み込み
          <input type="file" accept="application/json,.json" hidden onChange={(e) => doImport(e.target.files?.[0])} />
        </label>
      </div>
      <p className="muted small">読み込みは更新日時の新しい方を残してマージします（上書き消去はしません）。</p>
      {msg && <p className="ok">{msg}</p>}

      </section>
      <section className="group">
      <h3>その他</h3>
      <p className="muted small">使いにくい所、おかしい所、ほしい機能。サインインなしで送れます。</p>
      <button className="btn" onClick={onFeedback}>
        意見・文句を送る
      </button>
      <button className="btn ghost small" onClick={onShowOnboarding}>
        はじめにの案内をもう一度見る
      </button>

      </section>
      <section className="group">
      <h3>クレジット</h3>
      <dl className="credits">
        <dt>組み込み単語データ</dt>
        <dd>
          日本語の意味・語法・例文・訳は、すべてこのアプリのために書き下ろしたものです。
          市販の単語集・辞書からの転載はありません。頻度順位はおおよその目安です。
        </dd>
        <dt>単語のレベル（CEFR）</dt>
        <dd>
          The CEFR-J Wordlist Version 1.5. Compiled by Yukio Tono, Tokyo University of Foreign Studies. Retrieved from
          http://www.cefr-j.org/download.html（東京外国語大学 投野由紀夫研究室）
        </dd>
        <dd>
          Octanove Vocabulary Profile for C1/C2 levels, version 1.0（Octanove Labs、CC BY-SA 4.0
          https://creativecommons.org/licenses/by-sa/4.0/）
        </dd>
        <dd>
          各語のレベルは上記の語彙表を参照して付けたものです（どちらにも載っていない熟語などは推定）。語彙表そのものは収録していません。
        </dd>
        <dt>ソフトウェア</dt>
        <dd>React（MIT）、Dexie.js（Apache-2.0）、ts-fsrs（MIT）、Vite・vite-plugin-pwa（MIT）、Workbox（MIT）</dd>
      </dl>
      </section>
    </div>
  );
}
