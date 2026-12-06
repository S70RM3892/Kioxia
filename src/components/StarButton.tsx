import { useEffect, useState } from 'react';
import { isStarred, toggleStar } from '../db/extras';

export function StarButton({ wordId }: { wordId: string }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    isStarred(wordId).then((v) => alive && setOn(v));
    return () => {
      alive = false;
    };
  }, [wordId]);
  return (
    <button
      type="button"
      className={on ? 'star-btn on' : 'star-btn'}
      aria-pressed={on}
      aria-label={on ? 'スターを外す' : 'スターを付ける'}
      onClick={async (e) => {
        e.stopPropagation();
        setOn(await toggleStar(wordId));
      }}
    >
      {on ? '★' : '☆'}
    </button>
  );
}
