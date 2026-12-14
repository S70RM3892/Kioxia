/**
 * 語源博物館: 接頭辞・語根・接尾辞の展示。
 * 部屋（接頭辞／語根／接尾辞）→ 展示ケース（意味の分類）→ 展示（形・意味・由来・例語の分解）。
 * 例語の部分から別の展示へ、単語道場に入っている例語からは単語の項目へ移れる。
 */
import { useEffect, useMemo, useState } from 'react';
import type { Settings } from '../db/types';
import { listWords } from '../db/repo';
import { loadMuseum } from '../data/museum';
import { isExhibitPart, linkedExhibit, searchExhibits, type Exhibit, type Museum as MuseumData, type RoomId } from '../data/museumParse';
import { WordEntry } from '../components/WordEntry';

const ROOM_SHORT: Record<RoomId, string> = { prefix: '接頭辞', root: '語根', suffix: '接尾辞' };

/** 部屋に合わせてハイフンをつける（pre- / spect / -tion） */
function formLabel(room: RoomId, form: string): string {
  return room === 'prefix' ? `${form}-` : room === 'suffix' ? `-${form}` : form;
}

/** 展示札の見出し（異形が多いときは 2 つまで） */
function plaqueLabel(e: Exhibit): string {
  const shown = e.forms.slice(0, 2).map((f) => formLabel(e.room, f));
  return shown.join(' / ') + (e.forms.length > 2 ? ' …' : '');
}

export default function Museum({
  settings,
  onExit,
  onStudyWord,
}: {
  settings: Settings;
  onExit: () => void;
  onStudyWord: (wordId: string) => void;
}) {
  const museum = useMemo(loadMuseum, []);
  const [room, setRoom] = useState<RoomId>('prefix');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [wordId, setWordId] = useState<string | null>(null);
  /** 見出し（小文字）→ 単語の id。単語道場に入っている例語だけ押せる */
  const [ids, setIds] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    listWords().then((ws) => setIds(new Map(ws.map((w) => [w.headword.toLowerCase(), w.id] as const))));
  }, []);

  const hits = useMemo(() => searchExhibits(museum, query), [museum, query]);
  const current = museum.rooms.find((r) => r.id === room) ?? museum.rooms[0];
  const open = openId ? museum.byId.get(openId) : undefined;

  return (
    <div className="study museum">
      <header className="study-bar">
        <button className="btn ghost" onClick={onExit} aria-label="語源博物館を閉じる">
          ✕
        </button>
        <span className="mode-chip">語源博物館</span>
        <span className="muted small">{museum.exhibits.length} 点</span>
      </header>
      <div className="museum-scroll screen">
        <p className="muted small museum-lead">
          語を接頭辞・語根・接尾辞に分けると、初めて見る語でも意味の見当がつく。展示を開くと由来と例語の分解が見られる。
        </p>
        <input
          className="input"
          type="search"
          inputMode="search"
          placeholder="形・意味・例語でさがす（spect、見る、inspect）"
          aria-label="展示をさがす"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        {query.trim() ? (
          <section aria-label="さがした結果">
            <p className="muted small">{hits.length ? `${hits.length} 点` : '見つかりません'}</p>
            <div className="museum-grid">
              {hits.map((e) => (
                <Plaque key={e.id} exhibit={e} showRoom onOpen={setOpenId} />
              ))}
            </div>
          </section>
        ) : (
          current && (
            <>
              <div className="segmented museum-rooms" role="radiogroup" aria-label="部屋">
                {museum.rooms.map((r) => (
                  <button key={r.id} role="radio" aria-checked={room === r.id} className={room === r.id ? 'seg on' : 'seg'} onClick={() => setRoom(r.id)}>
                    {ROOM_SHORT[r.id]}
                  </button>
                ))}
              </div>
              <p className="museum-room-blurb">
                <strong>{current.name}</strong>
                <span className="muted small">{current.blurb}</span>
              </p>
              {current.galleries.map((g) => (
                <section key={g.name} className="museum-gallery" aria-label={g.name}>
                  <h3>
                    {g.name}
                    <span className="museum-count">{g.exhibits.length}</span>
                  </h3>
                  <div className="museum-grid">
                    {g.exhibits.map((e) => (
                      <Plaque key={e.id} exhibit={e} onOpen={setOpenId} />
                    ))}
                  </div>
                </section>
              ))}
            </>
          )
        )}
      </div>

      {open && (
        <ExhibitSheet
          key={open.id}
          museum={museum}
          exhibit={open}
          ids={ids}
          wordOpen={wordId !== null}
          onClose={() => setOpenId(null)}
          onOpenExhibit={setOpenId}
          onOpenWord={setWordId}
        />
      )}
      {wordId && (
        <WordEntry
          wordId={wordId}
          rate={settings.speechRate ?? 1}
          onClose={() => setWordId(null)}
          onReview={(id) => {
            setWordId(null);
            onStudyWord(id);
          }}
        />
      )}
    </div>
  );
}

function Plaque({ exhibit, showRoom, onOpen }: { exhibit: Exhibit; showRoom?: boolean; onOpen: (id: string) => void }) {
  return (
    <button className="museum-plaque" onClick={() => onOpen(exhibit.id)}>
      <span className="museum-form">{plaqueLabel(exhibit)}</span>
      <span className="museum-meaning">{exhibit.meaning}</span>
      {showRoom && <span className="museum-room-tag">{ROOM_SHORT[exhibit.room]}</span>}
    </button>
  );
}

function ExhibitSheet({
  museum,
  exhibit,
  ids,
  wordOpen,
  onClose,
  onOpenExhibit,
  onOpenWord,
}: {
  museum: MuseumData;
  exhibit: Exhibit;
  ids: Map<string, string>;
  /** 単語の項目を上に開いているあいだは Escape をそちらに任せる */
  wordOpen: boolean;
  onClose: () => void;
  onOpenExhibit: (id: string) => void;
  onOpenWord: (wordId: string) => void;
}) {
  useEffect(() => {
    if (wordOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, wordOpen]);
  const roomName = museum.rooms.find((r) => r.id === exhibit.room)?.name ?? ROOM_SHORT[exhibit.room];

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet museum-sheet" role="dialog" aria-modal="true" aria-label={exhibit.forms.join(' / ')} onClick={(e) => e.stopPropagation()}>
        <div className="museum-sheet-head">
          <span className="mode-chip">{roomName}</span>
          <span className="muted small">{exhibit.gallery}</span>
        </div>
        <h2 className="museum-title">{exhibit.forms.map((f) => formLabel(exhibit.room, f)).join(' / ')}</h2>
        <p className="museum-sheet-meaning">{exhibit.meaning}</p>
        <p className="muted small museum-origin">由来: {exhibit.origin}</p>
        {exhibit.notes.map((n) => (
          <p key={n} className="museum-note">
            {n}
          </p>
        ))}

        <h3>例語</h3>
        <ul className="museum-examples">
          {exhibit.examples.map((x) => {
            const id = ids.get(x.word.toLowerCase());
            return (
              <li key={x.word} className="museum-example">
                <div className="museum-ex-head">
                  {id ? (
                    <button className="museum-word" onClick={() => onOpenWord(id)}>
                      {x.word}
                    </button>
                  ) : (
                    <span className="museum-word plain">{x.word}</span>
                  )}
                  <span className="museum-ex-meaning">{x.meaning}</span>
                </div>
                <div className="museum-parts">
                  {x.parts.map((p, i) => {
                    const on = isExhibitPart(exhibit, p);
                    const link = linkedExhibit(museum, exhibit, x, i);
                    const inner = (
                      <>
                        <span className="museum-part-text">{p.text}</span>
                        <span className="museum-part-gloss">{p.gloss}</span>
                      </>
                    );
                    return (
                      <span key={i} className="museum-part-wrap">
                        {i > 0 && (
                          <span className="museum-plus" aria-hidden="true">
                            ＋
                          </span>
                        )}
                        {link ? (
                          <button
                            className={on ? 'museum-part on link' : 'museum-part link'}
                            onClick={() => onOpenExhibit(link.id)}
                            aria-label={`${p.text}（${p.gloss}）の展示を開く`}
                          >
                            {inner}
                          </button>
                        ) : (
                          <span className={on ? 'museum-part on' : 'museum-part'}>{inner}</span>
                        )}
                      </span>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
        <p className="muted small">色のついた部分がこの展示。下線の部分を押すとその展示へ、緑の例語を押すと単語の項目を開く。</p>
        <div className="row gap sheet-actions">
          <button className="btn grow" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
