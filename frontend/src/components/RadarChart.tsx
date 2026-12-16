type Axis = { label: string; value: number | null };

/** A small dependency-free radar ("web") chart, drawn from N axis values
 *  (0-100). Everything — grid, data polygon and labels — lives inside one SVG
 *  viewBox, so the whole chart scales fluidly with its container.
 *
 *  - An axis with `value: null` has no data yet: it's drawn at the centre
 *    with a hollow point and a "—" label instead of a made-up number.
 *  - `previous` (same axes, same order) draws the previous period as a dashed
 *    outline under the current one, so progress is visible at a glance.
 *
 *  Neutral grid, sage data highlight — DESIGN_SYSTEM.md §6 ("neutral bars,
 *  sage highlights, minimal grid lines"). Assumes a light card background. */
export default function RadarChart({ axes, previous, size = 320 }: { axes: Axis[]; previous?: Axis[]; size?: number }) {
  const n = axes.length;
  const center = size / 2;
  const radius = size / 2 - 62;

  const pointAt = (index: number, fraction: number) => {
    const angle = (Math.PI * 2 * index) / n - Math.PI / 2;
    return {
      x: center + Math.cos(angle) * radius * fraction,
      y: center + Math.sin(angle) * radius * fraction,
    };
  };
  const toPath = (list: Axis[]) =>
    list
      .map((a, i) => pointAt(i, (a.value ?? 0) / 100))
      .map((p) => `${p.x},${p.y}`)
      .join(' ');

  const dataPoints = axes.map((a, i) => pointAt(i, (a.value ?? 0) / 100));
  const gridLevels = [0.25, 0.5, 0.75, 1];
  const hasData = axes.some((a) => a.value !== null);
  const hasPrevious = !!previous && previous.some((a) => a.value !== null);

  return (
    <div className="mx-auto w-full" style={{ maxWidth: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className="h-auto w-full" role="img" aria-label={axes.map((a) => `${a.label}: ${a.value ?? 'məlumat yoxdur'}`).join(', ')}>
        {gridLevels.map((level) => (
          <polygon
            key={level}
            points={axes.map((_, i) => pointAt(i, level)).map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            className="stroke-border"
            strokeWidth={1}
          />
        ))}
        {axes.map((_, i) => {
          const p = pointAt(i, 1);
          return <line key={i} x1={center} y1={center} x2={p.x} y2={p.y} className="stroke-border" strokeWidth={1} />;
        })}
        {hasPrevious && (
          <polygon points={toPath(previous!)} fill="none" className="stroke-text-400" strokeWidth={1.5} strokeDasharray="4 4" />
        )}
        {hasData && (
          <>
            <polygon points={toPath(axes)} className="fill-sage/35 stroke-sage" strokeWidth={2} />
            {dataPoints.map((p, i) =>
              axes[i].value === null ? null : <circle key={i} cx={p.x} cy={p.y} r={4} className="fill-sage" />,
            )}
          </>
        )}
        {axes.map((a, i) => {
          const p = pointAt(i, 1.24);
          const anchor = p.x < center - 10 ? 'end' : p.x > center + 10 ? 'start' : 'middle';
          // a long two-word label ("Məkan təfəkkürü") wraps onto two lines
          const lines = a.label.length > 10 && a.label.includes(' ') ? [a.label.slice(0, a.label.indexOf(' ')), a.label.slice(a.label.indexOf(' ') + 1)] : [a.label];
          return (
            <text key={a.label} x={p.x} y={p.y} textAnchor={anchor} dominantBaseline="middle">
              {lines.map((line, li) => (
                <tspan key={li} x={p.x} dy={li === 0 ? (lines.length === 2 ? '-0.95em' : '-0.3em') : '1.3em'} className="fill-text-900 text-[13px] font-bold">
                  {line}
                </tspan>
              ))}
              <tspan x={p.x} dy="1.3em" className={`text-[12px] font-bold tabular-nums ${a.value === null ? 'fill-text-400' : 'fill-text-500'}`}>
                {a.value === null ? '—' : a.value}
              </tspan>
            </text>
          );
        })}
      </svg>
    </div>
  );
}
