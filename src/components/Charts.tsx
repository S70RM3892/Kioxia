/**
 * 統計画面の図（手作りの SVG / HTML）。色はテーマの変数に従う。
 * どの図も、棒や点を押すとその値が図の上の 1 行（読み出し）に出る。スマホでも値が読める。
 */
import { useState, type ReactNode } from 'react';

const W = 320;
const LEFT = 30;
const RIGHT = 8;
const TOP = 8;
const BOTTOM = 20;

function niceStep(raw: number): number {
  if (raw <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

/** 上の角だけ丸めた棒 */
function roundedTop(x: number, yTop: number, w: number, h: number, r: number): string {
  const yb = yTop + h;
  return `M${x},${yb} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yb} Z`;
}

export function Legend({ items }: { items: { cls: string; label: string }[] }) {
  return (
    <ul className="legend">
      {items.map((it) => (
        <li key={it.label}>
          <i className={`legend-key ${it.cls}`} aria-hidden />
          {it.label}
        </li>
      ))}
    </ul>
  );
}

function Readout({ children }: { children: ReactNode }) {
  return (
    <p className="chart-readout" aria-live="polite">
      {children}
    </p>
  );
}

export interface Column {
  label: string;
  tick?: boolean;
  /** 下の段（主） */
  value: number;
  /** 上に積む段（従） */
  extra?: number;
  /** 押したときの読み出し */
  readout: string;
  /** 強調（今日など） */
  mark?: boolean;
}

/** 縦棒（1 段または 2 段積み） */
export function Columns({ cols, hint, height = 150, label }: { cols: Column[]; hint: string; height?: number; label: string }) {
  const [sel, setSel] = useState<number | null>(null);
  const plotW = W - LEFT - RIGHT;
  const plotH = height - TOP - BOTTOM;
  const max = Math.max(1, ...cols.map((c) => c.value + (c.extra ?? 0)));
  const step = niceStep(max / 3);
  const yMax = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= yMax; v += step) ticks.push(v);
  const slot = plotW / cols.length;
  const gap = slot > 6 ? 2 : 1;
  const barW = Math.max(1.5, slot - gap);
  const y = (v: number) => TOP + plotH - (v / yMax) * plotH;
  return (
    <figure className="chart-fig">
      <Readout>{sel === null ? hint : cols[sel].readout}</Readout>
      <svg className="chart" viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={LEFT - 4} y={y(t) + 3} className="chart-tick" textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {cols.map((c, i) => {
          const x = LEFT + i * slot + gap / 2;
          const total = c.value + (c.extra ?? 0);
          const hasExtra = (c.extra ?? 0) > 0;
          const cls = `${sel === i ? ' sel' : ''}${c.mark ? ' mark' : ''}`;
          return (
            <g key={i} onClick={() => setSel(sel === i ? null : i)}>
              <rect x={LEFT + i * slot} y={TOP} width={slot} height={plotH + BOTTOM} className={`chart-hit${sel === i ? ' sel' : ''}`} />
              {c.value > 0 &&
                (hasExtra ? (
                  <rect className={`chart-bar${cls}`} x={x} y={y(c.value)} width={barW} height={TOP + plotH - y(c.value)} />
                ) : (
                  <path
                    className={`chart-bar${cls}`}
                    d={roundedTop(x, y(c.value), barW, TOP + plotH - y(c.value), Math.min(3, barW / 2, TOP + plotH - y(c.value)))}
                  />
                ))}
              {hasExtra && (
                <path
                  className={`chart-bar alt${cls}`}
                  d={roundedTop(x, y(total), barW, Math.max(0.5, y(c.value) - y(total) - (c.value > 0 ? 1 : 0)), Math.min(3, barW / 2, (y(c.value) - y(total)) / 2))}
                />
              )}
              {c.tick && (
                <text x={x + barW / 2} y={height - 6} className="chart-tick" textAnchor="middle">
                  {c.label}
                </text>
              )}
            </g>
          );
        })}
        <line x1={LEFT} x2={W - RIGHT} y1={TOP + plotH} y2={TOP + plotH} className="chart-axis" />
      </svg>
    </figure>
  );
}

export interface LinePoint {
  label: string;
  tick?: boolean;
  /** 値（無い日は null。線はつながない） */
  value: number | null;
  readout: string;
}

/** 折れ線。yMax を渡すと固定（割合は 100）。area で下を薄く塗る */
export function Line({
  points,
  hint,
  label,
  yMax: fixedMax,
  unit = '',
  area = false,
  guide,
  height = 140,
}: {
  points: LinePoint[];
  hint: string;
  label: string;
  yMax?: number;
  unit?: string;
  area?: boolean;
  /** 目安の横線（値と名前） */
  guide?: { value: number; label: string };
  height?: number;
}) {
  const [sel, setSel] = useState<number | null>(null);
  const plotW = W - LEFT - RIGHT;
  const plotH = height - TOP - BOTTOM;
  const vals = points.map((p) => p.value).filter((v): v is number => v !== null);
  const max = fixedMax ?? Math.max(1, ...vals);
  const step = fixedMax ? fixedMax / 4 : niceStep(max / 3);
  const yMax = fixedMax ?? Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= yMax; v += step) ticks.push(v);
  const slot = plotW / points.length;
  const cx = (i: number) => LEFT + i * slot + slot / 2;
  const y = (v: number) => TOP + plotH - (v / yMax) * plotH;
  // 値のある日が続く区間ごとに線を引く
  const runs: number[][] = [];
  let run: number[] = [];
  points.forEach((p, i) => {
    if (p.value === null) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push(i);
  });
  if (run.length) runs.push(run);
  const few = vals.length <= 12;
  return (
    <figure className="chart-fig">
      <Readout>{sel === null ? hint : points[sel].readout}</Readout>
      <svg className="chart" viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={LEFT - 4} y={y(t) + 3} className="chart-tick" textAnchor="end">
              {t}
              {unit}
            </text>
          </g>
        ))}
        {guide && (
          <g>
            <line x1={LEFT} x2={W - RIGHT} y1={y(guide.value)} y2={y(guide.value)} className="chart-guide" />
            <text x={W - RIGHT} y={y(guide.value) - 3} className="chart-tick" textAnchor="end">
              {guide.label}
            </text>
          </g>
        )}
        {runs.map((r, k) => {
          const d = r.map((i, j) => `${j ? 'L' : 'M'}${cx(i)},${y(points[i].value as number)}`).join(' ');
          return (
            <g key={k}>
              {area && r.length > 1 && <path className="chart-area" d={`${d} L${cx(r[r.length - 1])},${TOP + plotH} L${cx(r[0])},${TOP + plotH} Z`} />}
              {r.length > 1 && <path className="chart-line" d={d} />}
            </g>
          );
        })}
        {points.map((p, i) => (
          <g key={i} onClick={() => setSel(sel === i ? null : i)}>
            <rect x={LEFT + i * slot} y={TOP} width={slot} height={plotH + BOTTOM} className={`chart-hit${sel === i ? ' sel' : ''}`} />
            {p.value !== null && (few || sel === i || i === points.length - 1) && (
              <circle className={`chart-dot${sel === i ? ' sel' : ''}`} cx={cx(i)} cy={y(p.value)} r={sel === i ? 4.5 : 3.5} />
            )}
            {p.tick && (
              <text x={cx(i)} y={height - 6} className="chart-tick" textAnchor="middle">
                {p.label}
              </text>
            )}
          </g>
        ))}
        <line x1={LEFT} x2={W - RIGHT} y1={TOP + plotH} y2={TOP + plotH} className="chart-axis" />
      </svg>
    </figure>
  );
}

/** 12 週のカレンダー（月曜はじまり、列 = 週）。濃いほど解答が多い */
export function Heatmap({ days, hint }: { days: { label: string; value: number; readout: string }[]; hint: string }) {
  const [sel, setSel] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.value));
  return (
    <figure className="chart-fig">
      <Readout>{sel === null ? hint : days[sel].readout}</Readout>
      <div className="heat-wrap">
        <div className="heat-days" aria-hidden>
          <span>月</span>
          <span>水</span>
          <span>金</span>
          <span>日</span>
        </div>
        <div className="heat" role="img" aria-label="過去 12 週の解答数。濃いほど多い">
          {days.map((d, i) => (
            <button
              key={i}
              type="button"
              className={`heat-cell h${d.value === 0 ? 0 : Math.min(4, Math.ceil((d.value / max) * 4))}${sel === i ? ' sel' : ''}`}
              aria-label={d.readout}
              onClick={() => setSel(sel === i ? null : i)}
            />
          ))}
        </div>
      </div>
      <div className="heat-scale" aria-hidden>
        少
        {[0, 1, 2, 3, 4].map((k) => (
          <i key={k} className={`heat-cell h${k}`} />
        ))}
        多
      </div>
    </figure>
  );
}

/** 横棒の一覧（割合）。右に数値、棒の上に当て推量の線を引ける */
export function Meters({
  rows,
}: {
  rows: { label: string; ratio: number | null; value: string; sub?: string; chance?: number; chanceTitle?: string }[];
}) {
  return (
    <ul className="meters">
      {rows.map((r) => (
        <li key={r.label}>
          <span className="meter-label">{r.label}</span>
          <span className="meter-track">
            {r.ratio !== null && <b style={{ width: `${Math.max(1.5, r.ratio * 100)}%` }} />}
            {r.chance !== undefined && <i className="meter-chance" style={{ left: `${r.chance * 100}%` }} title={r.chanceTitle ?? '当て推量で当たる割合'} />}
          </span>
          <span className="meter-value">{r.value}</span>
          {r.sub && <span className="meter-sub">{r.sub}</span>}
        </li>
      ))}
    </ul>
  );
}

/** 1 本の帯で内訳を見せる（順序のある段階） */
export function Stack({ parts }: { parts: { label: string; value: number; cls: string }[] }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <div className="stack-fig">
      <div className="stack" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join('、')}>
        {parts
          .filter((p) => p.value > 0)
          .map((p) => (
            <span key={p.label} className={p.cls} style={{ flexGrow: p.value }} />
          ))}
      </div>
      <ul className="stack-legend">
        {parts.map((p) => (
          <li key={p.label}>
            <i className={`legend-key ${p.cls}`} aria-hidden />
            <span>{p.label}</span>
            <strong>{p.value}</strong>
            <span className="muted">{total ? `${Math.round((p.value / total) * 100)}%` : '–'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 正答率の輪 */
export function Ring({ ratio, size = 44 }: { ratio: number | null; size?: number }) {
  const r = 16;
  const c = 2 * Math.PI * r;
  return (
    <svg className="ring-fig" width={size} height={size} viewBox="0 0 40 40" aria-hidden>
      <circle cx="20" cy="20" r={r} className="ring-bg" />
      {ratio !== null && ratio > 0 && (
        <circle cx="20" cy="20" r={r} className="ring-fg" strokeDasharray={`${c * ratio} ${c}`} transform="rotate(-90 20 20)" />
      )}
    </svg>
  );
}

/**
 * 忘却曲線: 復習するたびに 100% に戻り、次はゆっくり落ちる「のこぎり形」。
 * 点線は一度覚えたきり復習しなかった場合。区間を押すとその復習の間隔が読み出しに出る。
 */
export function ForgettingCurve({
  segments,
  noReview,
  days,
  target,
  hint,
  label,
  height = 170,
}: {
  segments: { from: number; to: number; interval: number; points: { day: number; r: number }[] }[];
  noReview: { day: number; r: number }[];
  days: number;
  /** 目標定着率（0〜1） */
  target: number;
  hint: string;
  label: string;
  height?: number;
}) {
  const [sel, setSel] = useState<number | null>(null);
  const Y_MIN = 0.4;
  const plotW = W - LEFT - RIGHT;
  const plotH = height - TOP - BOTTOM;
  const x = (d: number) => LEFT + (d / days) * plotW;
  const y = (r: number) => TOP + plotH - ((Math.max(Y_MIN, r) - Y_MIN) / (1 - Y_MIN)) * plotH;
  const path = (pts: { day: number; r: number }[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.day).toFixed(1)},${y(p.r).toFixed(1)}`).join(' ');
  const visible = noReview.filter((p) => p.r >= Y_MIN);
  const xTicks = [0, 15, 30, 45, 60].filter((d) => d <= days);
  const readout = (i: number) => {
    const s = segments[i];
    const start = s.from === 0 ? '覚えた日' : `${s.from} 日目に復習`;
    return `${start} → 次は ${s.interval} 日後（${s.from + s.interval} 日目）`;
  };
  return (
    <figure className="chart-fig">
      <Readout>{sel === null ? hint : readout(sel)}</Readout>
      <svg className="chart" viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label}>
        {[0.4, 0.6, 0.8, 1].map((t) => (
          <g key={t}>
            <line x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={LEFT - 4} y={y(t) + 3} className="chart-tick" textAnchor="end">
              {Math.round(t * 100)}%
            </text>
          </g>
        ))}
        <line x1={LEFT} x2={W - RIGHT} y1={y(target)} y2={y(target)} className="chart-guide" />
        <text x={W - RIGHT} y={y(target) + 11} className="chart-tick" textAnchor="end">
          目標 {Math.round(target * 100)}%
        </text>
        <path className="chart-line ghost" d={path(visible)} />
        {segments.map((s, i) => (
          <g key={i} onClick={() => setSel(sel === i ? null : i)}>
            <rect x={x(s.from)} y={TOP} width={Math.max(1, x(s.to) - x(s.from))} height={plotH + BOTTOM} className={`chart-hit${sel === i ? ' sel' : ''}`} />
            <path className="chart-area" d={`${path(s.points)} L${x(s.to).toFixed(1)},${TOP + plotH} L${x(s.from).toFixed(1)},${TOP + plotH} Z`} />
            <path className="chart-line" d={path(s.points)} />
            {i > 0 && <line className="chart-line jump" x1={x(s.from)} x2={x(s.from)} y1={y(target)} y2={y(1)} />}
            <circle className={`chart-dot${sel === i ? ' sel' : ''}`} cx={x(s.from)} cy={y(1)} r={sel === i ? 4.5 : 3.5} />
          </g>
        ))}
        {xTicks.map((d) => (
          <text key={d} x={x(d)} y={height - 6} className="chart-tick" textAnchor={d === 0 ? 'start' : d === days ? 'end' : 'middle'}>
            {d === 0 ? '覚えた日' : `${d} 日`}
          </text>
        ))}
        <line x1={LEFT} x2={W - RIGHT} y1={TOP + plotH} y2={TOP + plotH} className="chart-axis" />
      </svg>
    </figure>
  );
}
