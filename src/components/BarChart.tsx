/**
 * 手作りの棒グラフ（SVG、1 系列）。軸ラベル付き、装飾なし、色はテーマの変数に従う。
 * 各棒にホバー／タップで値を出す（<title>）。同じ値は表でも読める（呼び出し側で表を併記）。
 */
export interface Bar {
  label: string;
  /** 軸の目盛りに出すか（混み合うので間引く） */
  tick?: boolean;
  value: number;
  title: string;
}

export function BarChart({ bars, yLabel, xLabel, height = 140 }: { bars: Bar[]; yLabel: string; xLabel: string; height?: number }) {
  const W = 320;
  const H = height;
  const left = 30;
  const right = 6;
  const top = 8;
  const bottom = 30;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const max = Math.max(1, ...bars.map((b) => b.value));
  // きりのよい目盛り
  const step = niceStep(max / 3);
  const yMax = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= yMax; v += step) ticks.push(v);
  const slot = plotW / bars.length;
  const barW = Math.max(2, slot - 2); // 棒の間に 2px のすき間
  const y = (v: number) => top + plotH - (v / yMax) * plotH;

  return (
    <figure className="chart-fig">
      <figcaption className="chart-ylabel">{yLabel}</figcaption>
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${yLabel}（横軸: ${xLabel}）`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={W - right} y1={y(t)} y2={y(t)} className="chart-grid" />
          <text x={left - 4} y={y(t) + 3} className="chart-tick" textAnchor="end">
            {t}
          </text>
        </g>
      ))}
      {bars.map((b, i) => {
        const x = left + i * slot + 1;
        const h = top + plotH - y(b.value);
        return (
          <g key={i}>
            {/* 当たり判定は棒より大きく */}
            <rect x={left + i * slot} y={top} width={slot} height={plotH} className="chart-hit">
              <title>{b.title}</title>
            </rect>
            {b.value > 0 && (
              <path className="chart-bar" d={roundedTop(x, y(b.value), barW, h, Math.min(3, barW / 2, h))}>
                <title>{b.title}</title>
              </path>
            )}
            {b.tick && (
              <text x={x + barW / 2} y={H - bottom + 12} className="chart-tick" textAnchor="middle">
                {b.label}
              </text>
            )}
          </g>
        );
      })}
      <line x1={left} x2={W - right} y1={top + plotH} y2={top + plotH} className="chart-axis" />
      <text x={left + plotW / 2} y={H - 4} className="chart-axis-label" textAnchor="middle">
        {xLabel}
      </text>
    </svg>
    </figure>
  );
}

function niceStep(raw: number): number {
  if (raw <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

/** 上の角だけ丸めた棒（基線側は角ばらせる） */
function roundedTop(x: number, yTop: number, w: number, h: number, r: number): string {
  const yb = yTop + h;
  return `M${x},${yb} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yb} Z`;
}
