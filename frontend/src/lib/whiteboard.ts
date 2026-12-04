/**
 * The lesson whiteboard's model. A board is a list of operations (strokes,
 * shapes, text) with coordinates normalized to 0..1, so every screen draws
 * the same picture at its own size. It is always drawn on a fixed 16:9
 * canvas (BOARD_W × BOARD_H) — also what the saved picture is.
 */

export const BOARD_W = 1600;
export const BOARD_H = 900;
export const BOARD_BG = '#ffffff';

export type Tool = 'pen' | 'marker' | 'eraser' | 'line' | 'rect' | 'ellipse' | 'text';

export interface BoardOp {
  id: string;
  tool: Tool;
  color: string;
  /** 1–4: thin, medium, thick, very thick */
  size: number;
  /** [x0, y0, x1, y1, ...] normalized; shapes use start and end, text one point. */
  pts: number[];
  text?: string;
  /** "teacher" or the drawing student's id */
  by: string;
}

/** Messages between the browsers over the lesson's data channel. */
export type BoardMessage =
  | { k: 'sync'; ops: BoardOp[] }
  | { k: 'op'; op: BoardOp }
  | { k: 'live'; op: BoardOp }
  | { k: 'undo'; id: string }
  | { k: 'clear' };

export const COLORS = ['#1f2937', '#e11d48', '#2563eb', '#16a34a', '#f59e0b', '#7c3aed'];
export const SIZES = [1, 2, 3, 4];

const STROKE_PX = [0, 3, 6, 12, 22];
const TEXT_PX = [0, 28, 40, 56, 80];

export function newOpId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

/** Draws one operation on a context sized BOARD_W × BOARD_H. */
export function drawOp(ctx: CanvasRenderingContext2D, op: BoardOp) {
  const p = op.pts;
  if (p.length < 2) return;
  const X = (i: number) => p[i] * BOARD_W;
  const Y = (i: number) => p[i + 1] * BOARD_H;
  const width = STROKE_PX[op.size] ?? 6;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 1;
  switch (op.tool) {
    case 'pen':
    case 'marker':
    case 'eraser': {
      ctx.strokeStyle = op.tool === 'eraser' ? BOARD_BG : op.color;
      ctx.lineWidth = op.tool === 'eraser' ? width * 4 : op.tool === 'marker' ? width * 3 : width;
      if (op.tool === 'marker') ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.moveTo(X(0), Y(0));
      if (p.length === 2) ctx.lineTo(X(0) + 0.01, Y(0));
      // smooth through midpoints
      for (let i = 2; i < p.length - 2; i += 2) {
        const mx = (X(i) + X(i + 2)) / 2;
        const my = (Y(i) + Y(i + 2)) / 2;
        ctx.quadraticCurveTo(X(i), Y(i), mx, my);
      }
      if (p.length > 2) ctx.lineTo(X(p.length - 2), Y(p.length - 2));
      ctx.stroke();
      break;
    }
    case 'line':
    case 'rect':
    case 'ellipse': {
      if (p.length < 4) break;
      ctx.strokeStyle = op.color;
      ctx.lineWidth = width;
      ctx.beginPath();
      const [x0, y0, x1, y1] = [X(0), Y(0), X(2), Y(2)];
      if (op.tool === 'line') {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      } else if (op.tool === 'rect') {
        ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      } else {
        ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
      }
      ctx.stroke();
      break;
    }
    case 'text': {
      if (!op.text) break;
      ctx.fillStyle = op.color;
      ctx.font = `600 ${TEXT_PX[op.size] ?? 40}px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      op.text.split('\n').forEach((line, i) => ctx.fillText(line, X(0), Y(0) + i * (TEXT_PX[op.size] ?? 40) * 1.25));
      break;
    }
  }
  ctx.restore();
}

/** Redraws the whole board: background, finished ops, then in-progress ones. */
export function renderBoard(ctx: CanvasRenderingContext2D, ops: BoardOp[], live: BoardOp[] = []) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = BOARD_BG;
  ctx.fillRect(0, 0, BOARD_W, BOARD_H);
  ctx.restore();
  for (const op of ops) drawOp(ctx, op);
  for (const op of live) drawOp(ctx, op);
}

/** The board as a PNG (for the lesson history). */
export function boardPng(ops: BoardOp[]): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = BOARD_W;
  canvas.height = BOARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('Lövhə şəkli yaradılmadı.'));
  renderBoard(ctx, ops);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Lövhə şəkli yaradılmadı.'))), 'image/png'),
  );
}

/** Applies a message from the data channel to a board (pure). */
export function applyMessage(ops: BoardOp[], msg: BoardMessage): BoardOp[] {
  switch (msg.k) {
    case 'sync':
      return msg.ops;
    case 'op':
      return ops.some((o) => o.id === msg.op.id) ? ops : [...ops, msg.op];
    case 'undo':
      return ops.filter((o) => o.id !== msg.id);
    case 'clear':
      return [];
    default:
      return ops;
  }
}

/** Basic shape check for ops arriving from another browser. */
export function isValidOp(op: unknown): op is BoardOp {
  if (!op || typeof op !== 'object') return false;
  const o = op as BoardOp;
  return (
    typeof o.id === 'string' &&
    ['pen', 'marker', 'eraser', 'line', 'rect', 'ellipse', 'text'].includes(o.tool) &&
    typeof o.color === 'string' &&
    o.color.length <= 16 &&
    typeof o.size === 'number' &&
    Array.isArray(o.pts) &&
    o.pts.length <= 20000 &&
    o.pts.every((n) => typeof n === 'number' && n >= -0.5 && n <= 1.5) &&
    (o.text === undefined || (typeof o.text === 'string' && o.text.length <= 500))
  );
}
