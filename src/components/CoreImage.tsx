/**
 * 核のイメージ: 多義語を貫く 1 つの像と、その動き（シグネチャーアニメーション）。
 * 動きは「型」ごとに 1 つ（向ける・収まる・覆う…）。単語ごとに描くのではなく、単語に型を割り当てる。
 * 1 秒以内で 1 回だけ再生し、押すともう一度。動きを減らす設定の端末では止まった絵を出す。
 */
import { useState, type CSSProperties, type ReactNode } from 'react';
import type { CoreEntry } from '../lib/cores';
import type { CoreSchema } from '../data/parse';

export const SCHEMA_LABELS: Record<CoreSchema, string> = {
  direct: '向ける',
  fit: '収まる',
  hold: '支える',
  cover: '覆う',
  cross: '越える',
  part: '離す',
  fill: '満たす',
  draw: '引き出す',
  push: '押す',
  rise: '上がる',
  fall: '下がる',
  turn: '変わる',
  join: '結ぶ',
  spread: '広がる',
  stand: '立つ',
  mark: '区切る',
};

/** 動かす要素: from → to へ移動（--from / --to は translate の値） */
const mv = (from: string, to: string, delay = 0): CSSProperties =>
  ({ '--from': from, '--to': to, animationDelay: `${delay}s` }) as CSSProperties;
/** 伸びる要素: 原点から拡大 */
const grow = (origin: string, axis: 'x' | 'y' | 'xy' = 'xy', delay = 0): CSSProperties =>
  ({ transformOrigin: origin, '--s0': axis === 'x' ? 'scale(0,1)' : axis === 'y' ? 'scale(1,0)' : 'scale(0.15)', animationDelay: `${delay}s` }) as CSSProperties;
const pop = (delay: number): CSSProperties => ({ animationDelay: `${delay}s` });

/** 型ごとの絵（48×48）。s = 動かない線、m = 主役（アクセント色） */
const ART: Record<CoreSchema, ReactNode> = {
  direct: (
    <>
      <circle className="s" cx="38" cy="24" r="6" />
      <line className="m sch-grow" x1="6" y1="24" x2="30" y2="24" style={grow('6px 24px', 'x')} />
      <circle className="m fill sch-move" cx="8" cy="24" r="3.5" style={mv('0px,0px', '24px,0px')} />
    </>
  ),
  fit: (
    <>
      <path className="s" d="M12 18 V38 H36 V18" />
      <rect className="m fill sch-move" x="15.5" y="4" width="17" height="13" rx="2" style={mv('0px,0px', '0px,17.5px')} />
    </>
  ),
  hold: (
    <>
      <path className="s" d="M10 30 Q10 40 24 40 Q38 40 38 30" />
      <circle className="m fill sch-move" cx="24" cy="10" r="7" style={mv('0px,0px', '0px,19px')} />
    </>
  ),
  cover: (
    <>
      <circle className="s" cx="24" cy="30" r="7" />
      <path className="m sch-move" d="M8 40 V26 Q8 12 24 12 Q40 12 40 26 V40" style={mv('0px,-14px', '0px,0px')} />
    </>
  ),
  cross: (
    <>
      <line className="s" x1="24" y1="20" x2="24" y2="42" />
      <path className="m sch-dash" d="M8 36 Q24 0 40 36" pathLength={1} />
      <circle className="m fill sch-pop" cx="40" cy="36" r="3.5" style={pop(0.55)} />
    </>
  ),
  part: (
    <>
      <rect className="m fill sch-move" x="12" y="14" width="12" height="20" rx="2" style={mv('0px,0px', '-7px,0px')} />
      <rect className="m sch-move" x="24" y="14" width="12" height="20" rx="2" style={mv('0px,0px', '7px,0px')} />
    </>
  ),
  fill: (
    <>
      <path className="s" d="M12 10 V38 H36 V10" />
      <rect className="m fill sch-grow" x="14" y="16" width="20" height="20" style={grow('24px 36px', 'y')} />
    </>
  ),
  draw: (
    <>
      <path className="s" d="M22 12 H8 V36 H22" />
      <line className="m sch-grow" x1="14" y1="24" x2="38" y2="24" style={grow('14px 24px', 'x')} />
      <circle className="m fill sch-move" cx="14" cy="24" r="3.5" style={mv('0px,0px', '26px,0px')} />
    </>
  ),
  push: (
    <>
      <rect className="s sch-move" x="4" y="16" width="8" height="16" rx="2" style={mv('0px,0px', '10px,0px')} />
      <circle className="m fill sch-move" cx="19" cy="24" r="6" style={mv('0px,0px', '18px,0px')} />
    </>
  ),
  rise: (
    <>
      <line className="s" x1="8" y1="42" x2="40" y2="42" />
      <line className="m sch-grow" x1="24" y1="40" x2="24" y2="14" style={grow('24px 40px', 'y')} />
      <path className="m sch-move" d="M17 16 L24 8 L31 16" style={mv('0px,24px', '0px,0px')} />
    </>
  ),
  fall: (
    <>
      <line className="s" x1="8" y1="6" x2="40" y2="6" />
      <line className="m sch-grow" x1="24" y1="8" x2="24" y2="34" style={grow('24px 8px', 'y')} />
      <path className="m sch-move" d="M17 32 L24 40 L31 32" style={mv('0px,-24px', '0px,0px')} />
    </>
  ),
  turn: (
    <>
      <circle className="s" cx="24" cy="24" r="2" />
      <g className="sch-spin" style={{ transformOrigin: '24px 24px' }}>
        <path className="m" d="M10 24 A14 14 0 0 1 38 24" />
        <path className="m" d="M33 19 L38 24 L43 19" />
      </g>
    </>
  ),
  join: (
    <>
      <circle className="m fill sch-move" cx="10" cy="24" r="5" style={mv('0px,0px', '9px,0px')} />
      <circle className="m sch-move" cx="38" cy="24" r="5" style={mv('0px,0px', '-9px,0px')} />
    </>
  ),
  spread: (
    <>
      <circle className="m fill" cx="24" cy="24" r="3" />
      <circle className="m sch-grow" cx="24" cy="24" r="11" style={grow('24px 24px')} />
      <circle className="s sch-grow" cx="24" cy="24" r="19" style={grow('24px 24px', 'xy', 0.12)} />
    </>
  ),
  stand: (
    <>
      <line className="s" x1="8" y1="40" x2="40" y2="40" />
      <rect className="m fill sch-grow" x="20" y="10" width="8" height="30" rx="2" style={grow('24px 40px', 'y')} />
    </>
  ),
  mark: (
    <>
      <line className="s" x1="6" y1="30" x2="42" y2="30" />
      <line className="m sch-pop" x1="14" y1="22" x2="14" y2="38" style={pop(0.05)} />
      <line className="m sch-pop" x1="24" y1="22" x2="24" y2="38" style={pop(0.3)} />
      <line className="m sch-pop" x1="34" y1="22" x2="34" y2="38" style={pop(0.55)} />
    </>
  ),
};

export function SchemaAnim({ schema, size = 56 }: { schema: CoreSchema; size?: number }) {
  const [run, setRun] = useState(0);
  return (
    <button type="button" className="schema-anim" onClick={() => setRun((n) => n + 1)} aria-label={`核の動き: ${SCHEMA_LABELS[schema]}（押すともう一度）`}>
      <svg key={run} viewBox="0 0 48 48" width={size} height={size} aria-hidden>
        {ART[schema]}
      </svg>
    </button>
  );
}

/** 核の 1 行（動き＋像）。語義ごとの道筋は SenseDetail が各語義の下に出す */
export function CoreImage({ entry }: { entry: CoreEntry }) {
  return (
    <div className="core-image">
      {entry.schema && <SchemaAnim schema={entry.schema} />}
      <div className="core-text">
        <span className="core-label">核{entry.schema ? `・${SCHEMA_LABELS[entry.schema]}` : ''}</span>
        <strong>{entry.core}</strong>
      </div>
    </div>
  );
}
