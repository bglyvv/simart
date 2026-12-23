import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatDateTime } from '../../lib/examService';
import { formatAzTime } from '../../lib/date';
import type { MetricPoint, RenderRange } from '../../lib/resourcesService';

const HEIGHT = 176;
const PAD = { top: 12, right: 8, bottom: 24, left: 62 };
const RANGE_MS: Record<RenderRange, number> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000 };

/** The top of a scale without a limit: a round number whose half is round
 *  too. `unit` is what one "1" means (MB or GB for bytes). */
function niceTop(max: number, unit: number, whole: boolean): number {
  if (max <= 0) return whole ? 2 : unit;
  const value = max / unit;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 4, 6, 8, 10].find((s) => s * power >= value) ?? 10;
  const top = step * power * unit;
  return whole ? Math.max(2, Math.round(top)) : top;
}

/** One series over time as a line. The current value is read with the
 *  pointer, a finger or the arrow keys (it is a slider for screen readers);
 *  `summary` is the same chart in words. A stretch without data is a gap. */
export default function MetricChart({
  title,
  summary,
  points,
  limit = null,
  range,
  takenAt,
  format,
  unitFor = () => 1,
  whole = false,
}: {
  title: string;
  summary: string;
  points: MetricPoint[];
  limit?: number | null;
  range: RenderRange;
  takenAt: string;
  format: (n: number) => string;
  unitFor?: (max: number) => number;
  /** The values are counts. */
  whole?: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const series = points
    .map((p) => ({ time: Date.parse(p.t), v: p.v }))
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.v))
    .sort((a, b) => a.time - b.time);
  const last = series.length - 1;
  const max = Math.max(0, ...series.map((p) => p.v));
  const end = Math.max(Date.parse(takenAt), series[last]?.time ?? 0);
  const start = Math.min(end - RANGE_MS[range], series[0]?.time ?? Infinity);
  const top = limit && limit >= max ? limit : niceTop(max, unitFor(max), whole);

  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (time: number) => PAD.left + ((time - start) / (end - start)) * plotW;
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;

  // Split where data is missing: more than 2.5 usual steps between points.
  const steps = series.slice(1).map((p, i) => p.time - series[i].time).sort((a, b) => a - b);
  const gap = (steps[Math.floor(steps.length / 2)] ?? 0) * 2.5;
  const runs: (typeof series)[] = [];
  series.forEach((p, i) => {
    if (i === 0 || p.time - series[i - 1].time > gap) runs.push([p]);
    else runs[runs.length - 1].push(p);
  });

  const shownIndex = active === null ? null : Math.min(active, last);
  const shown = shownIndex === null ? null : series[shownIndex];
  const describe = (p: { time: number; v: number }) => `${formatDateTime(new Date(p.time).toISOString())}: ${format(p.v)}`;
  const tickLabel = (time: number) => {
    const date = new Date(time);
    return range === '7d' ? formatDateTime(date.toISOString()).split(',')[0] : formatAzTime(date);
  };

  function pick(e: PointerEvent<HTMLDivElement>) {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    series.forEach((p, i) => {
      if (Math.abs(x(p.time) - px) < Math.abs(x(series[best].time) - px)) best = i;
    });
    setActive(best);
  }

  function onKeyDown(e: KeyboardEvent) {
    const at = shownIndex ?? last;
    const page = Math.max(1, Math.round(series.length / 10));
    const next = {
      ArrowLeft: at - 1,
      ArrowDown: at - 1,
      ArrowRight: at + 1,
      ArrowUp: at + 1,
      PageDown: at - page,
      PageUp: at + page,
      Home: 0,
      End: last,
    }[e.key];
    if (e.key === 'Escape') setActive(null);
    if (next === undefined) return;
    e.preventDefault();
    setActive(Math.min(last, Math.max(0, next)));
  }

  return (
    <div>
      <div
        ref={boxRef}
        role="slider"
        tabIndex={0}
        aria-label={`${title}: qrafikin nöqtələri`}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={shownIndex ?? last}
        aria-valuetext={describe(series[shownIndex ?? last])}
        onPointerMove={pick}
        onPointerDown={pick}
        // After a touch the value stays until the next tap elsewhere (blur).
        onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
        onFocus={() => setActive((a) => a ?? last)}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
        className="focus-ring relative w-full touch-pan-y rounded-sm select-none"
        style={{ height: HEIGHT }}
      >
        {width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden className="absolute inset-0 text-primary">
            {[0, top / 2, top].map((v) => (
              <g key={v}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} className="stroke-border" />
                <text x={PAD.left - 8} y={y(v) + 4} textAnchor="end" className="fill-text-500 text-[11px] tabular-nums">
                  {v === 0 ? '0' : format(v).replace(/\u00a0(nüvə|sorğu)$/, '')}
                </text>
              </g>
            ))}
            {[start, (start + end) / 2, end].map((time, i) => (
              <text
                key={time}
                x={x(time)}
                y={HEIGHT - 6}
                textAnchor={(['start', 'middle', 'end'] as const)[i]}
                className="fill-text-500 text-[11px] tabular-nums"
              >
                {tickLabel(time)}
              </text>
            ))}
            {runs.map((run) =>
              run.length === 1 ? (
                <circle key={run[0].time} cx={x(run[0].time)} cy={y(run[0].v)} r={2} fill="currentColor" />
              ) : (
                <g key={run[0].time}>
                  <path
                    d={`M${x(run[0].time)},${y(0)}${run.map((p) => `L${x(p.time)},${y(p.v)}`).join('')}L${x(run[run.length - 1].time)},${y(0)}Z`}
                    fill="currentColor"
                    opacity={0.1}
                  />
                  <path
                    d={`M${run.map((p) => `${x(p.time)},${y(p.v)}`).join('L')}`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              ),
            )}
            {!!limit && (
              <g>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(limit)} y2={y(limit)} className="stroke-error" strokeWidth={1.5} />
                <text x={width - PAD.right} y={y(limit) + 14} textAnchor="end" className="fill-text-700 text-[11px] font-semibold">
                  Limit
                </text>
              </g>
            )}
            {shown && (
              <g>
                <line x1={x(shown.time)} x2={x(shown.time)} y1={PAD.top} y2={PAD.top + plotH} className="stroke-text-400" />
                <circle cx={x(shown.time)} cy={y(shown.v)} r={5} fill="currentColor" className="stroke-surface" strokeWidth={2} />
              </g>
            )}
          </svg>
        )}
        {shown && width > 0 && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 z-10 rounded-sm border border-border bg-surface px-3 py-1.5 whitespace-nowrap shadow-float"
            // Slides from left- to right-aligned, so it never leaves the chart.
            style={{ left: x(shown.time), transform: `translateX(-${(x(shown.time) / width) * 100}%)` }}
          >
            <span className="block text-body-sm font-semibold text-text-900 tabular-nums">{format(shown.v)}</span>
            <span className="block text-caption text-text-500 tabular-nums">
              {formatDateTime(new Date(shown.time).toISOString())}
            </span>
          </div>
        )}
      </div>
      <p className="mt-1 text-caption text-text-500">{summary}</p>
    </div>
  );
}
