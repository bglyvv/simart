import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Circle, Eraser, Highlighter, Minus, Pencil, Square, Type } from 'lucide-react';
import { BOARD_H, BOARD_W, COLORS, SIZES, newOpId, renderBoard, type BoardOp, type Tool } from '../../lib/whiteboard';

const TOOLS: { tool: Tool; label: string; icon: ReactNode }[] = [
  { tool: 'pen', label: 'Qələm', icon: <Pencil size={17} /> },
  { tool: 'marker', label: 'Marker', icon: <Highlighter size={17} /> },
  { tool: 'eraser', label: 'Pozan', icon: <Eraser size={17} /> },
  { tool: 'line', label: 'Xətt', icon: <Minus size={17} /> },
  { tool: 'rect', label: 'Düzbucaqlı', icon: <Square size={16} /> },
  { tool: 'ellipse', label: 'Dairə', icon: <Circle size={16} /> },
  { tool: 'text', label: 'Mətn', icon: <Type size={17} /> },
];

const LIVE_EVERY_MS = 60;

/** The shared board: draws `ops` plus everyone's in-progress `live` ops, and
 *  (when `canDraw`) lets this user draw with a toolbar. Strokes are reported
 *  while drawing (`onLive`, throttled) and when finished (`onCommit`). */
export default function Whiteboard({
  ops,
  live,
  canDraw,
  by,
  onLive,
  onCommit,
  extraTools,
}: {
  ops: BoardOp[];
  live: BoardOp[];
  canDraw: boolean;
  by: string;
  onLive?: (op: BoardOp) => void;
  onCommit?: (op: BoardOp) => void;
  extraTools?: ReactNode;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(2);
  const [draft, setDraft] = useState<BoardOp | null>(null);
  const draftRef = useRef<BoardOp | null>(null);
  const lastLive = useRef(0);
  const [textAt, setTextAt] = useState<{ x: number; y: number } | null>(null);
  const [text, setText] = useState('');
  const textRef = useRef<HTMLInputElement>(null);

  // focus the text field once it's on screen
  useEffect(() => {
    if (textAt) requestAnimationFrame(() => textRef.current?.focus());
  }, [textAt]);

  // fit a 16:9 board into the space available
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const fit = () => {
      const w = Math.min(el.clientWidth, (el.clientHeight * BOARD_W) / BOARD_H);
      setBox({ w, h: (w * BOARD_H) / BOARD_W });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const frame = requestAnimationFrame(() => renderBoard(ctx, ops, draft ? [...live, draft] : live));
    return () => cancelAnimationFrame(frame);
  }, [ops, live, draft]);

  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };

  const report = useCallback(
    (op: BoardOp, force = false) => {
      const now = performance.now();
      if (force || now - lastLive.current > LIVE_EVERY_MS) {
        lastLive.current = now;
        onLive?.(op);
      }
    },
    [onLive],
  );

  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (!canDraw) return;
    const [x, y] = point(e);
    if (tool === 'text') {
      // keep the click from taking focus back from the text field
      e.preventDefault();
      setTextAt({ x, y });
      setText('');
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const op: BoardOp = { id: newOpId(), tool, color, size, pts: [x, y], by };
    draftRef.current = op;
    setDraft(op);
    report(op, true);
  }

  function move(e: PointerEvent<HTMLCanvasElement>) {
    const cur = draftRef.current;
    if (!cur) return;
    const [x, y] = point(e);
    let next: BoardOp;
    if (cur.tool === 'line' || cur.tool === 'rect' || cur.tool === 'ellipse') {
      next = { ...cur, pts: [cur.pts[0], cur.pts[1], x, y] };
    } else {
      const lx = cur.pts[cur.pts.length - 2];
      const ly = cur.pts[cur.pts.length - 1];
      if (Math.hypot(x - lx, y - ly) < 0.0015) return;
      next = { ...cur, pts: [...cur.pts, x, y] };
    }
    draftRef.current = next;
    setDraft(next);
    report(next);
  }

  function up() {
    const cur = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (!cur) return;
    if ((cur.tool === 'line' || cur.tool === 'rect' || cur.tool === 'ellipse') && cur.pts.length < 4) return;
    onCommit?.(cur);
  }

  function commitText() {
    if (textAt && text.trim()) {
      onCommit?.({ id: newOpId(), tool: 'text', color, size, pts: [textAt.x, textAt.y], text: text.trim().slice(0, 500), by });
    }
    setTextAt(null);
    setText('');
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {canDraw && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-surface p-1.5 shadow-soft">
          {TOOLS.map((t) => (
            <button
              key={t.tool}
              type="button"
              onClick={() => setTool(t.tool)}
              title={t.label}
              aria-label={t.label}
              aria-pressed={tool === t.tool}
              className={`flex size-9 items-center justify-center rounded-sm transition-colors ${
                tool === t.tool ? 'bg-primary text-white' : 'text-text-700 hover:bg-surface-alt'
              }`}
            >
              {t.icon}
            </button>
          ))}
          <span className="mx-1 h-6 w-px bg-border" />
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              aria-label={`Rəng ${c}`}
              aria-pressed={color === c}
              className={`size-7 rounded-full border-2 transition-transform duration-150 ease-out ${color === c ? 'scale-110 border-text-900' : 'border-white shadow'}`}
              style={{ backgroundColor: c }}
            />
          ))}
          <span className="mx-1 h-6 w-px bg-border" />
          {SIZES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSize(s)}
              aria-label={`Qalınlıq ${s}`}
              aria-pressed={size === s}
              className={`flex size-9 items-center justify-center rounded-sm ${size === s ? 'bg-surface-alt ring-2 ring-primary' : 'hover:bg-surface-alt'}`}
            >
              <span className="rounded-full bg-text-900" style={{ width: 3 + s * 3, height: 3 + s * 3 }} />
            </button>
          ))}
          {extraTools && (
            <>
              <span className="mx-1 h-6 w-px bg-border" />
              {extraTools}
            </>
          )}
        </div>
      )}
      <div ref={wrapRef} className="relative flex min-h-0 flex-1 items-center justify-center">
        <div className="relative" style={{ width: box.w, height: box.h }}>
          <canvas
            ref={canvasRef}
            width={BOARD_W}
            height={BOARD_H}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            className={`size-full touch-none rounded-md border border-border bg-white shadow-soft ${
              canDraw ? (tool === 'text' ? 'cursor-text' : 'cursor-crosshair') : 'cursor-default'
            }`}
            aria-label="Lövhə"
          />
          {textAt && (
            <input
              ref={textRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitText();
                if (e.key === 'Escape') setTextAt(null);
              }}
              onBlur={commitText}
              maxLength={500}
              placeholder="Mətn yazın, Enter"
              className="absolute min-w-40 rounded border border-primary bg-white/95 px-2 py-1 text-sm font-semibold outline-none"
              style={{ left: textAt.x * box.w, top: textAt.y * box.h, color }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
