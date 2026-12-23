/** The auth panel's child → family switch: the family art is revealed
 *  through a circle that grows from the glowing book, with a feathered edge,
 *  a golden glow riding the edge and sparkles scattered along it.
 *
 *  The art itself is never redrawn: both pictures stay the page's own
 *  <img>s, and the family one is cut by a CSS radial mask (`revealMask`), so
 *  the first and last frames are pixel-identical to the resting images. Only
 *  the glow and the sparkles go on a canvas (`drawRevealGlow`), which is
 *  screen-blended over the images and visible only while the switch runs.
 *
 *  Geometry is in the art's own pixel space (1024 × 1536), scaled to the
 *  art's box on the page, so the centre follows the art wherever the layout
 *  puts it. */

/** The art's own size; both files are 1024 × 1536. */
export const REVEAL_W = 1024;
export const REVEAL_H = 1536;
/** The child's glowing book (where its pages open and the butterflies
 *  rise), in art pixels. The circle grows from here into the family, and
 *  shrinks back into it, so the boy's book "opens" the family and takes it
 *  back. In the family picture the same point is the boy's face, just above
 *  the family's own book. One fixed centre for both directions keeps a
 *  switch that turns round mid-way smooth. */
const BOOK_X = 570;
const BOOK_Y = 790;
/** Gradient reach and the soft edge's half-width, in art pixels. */
const REACH = 1600;
const FEATHER = 155;
const SPARKLES = 110;
/** Time for a full switch; progress moves toward its target at this rate,
 *  so a switch can turn around mid-way and run back from where it is. */
export const REVEAL_MS = 1150;
/** Most canvas pixels drawn per frame (the backing store, not CSS px). */
const MAX_CANVAS_PIXELS = 3_000_000;

/** Backing-store scale for the glow canvas of `cssW × cssH`: the screen's
 *  pixel ratio, capped at 2 and at `MAX_CANVAS_PIXELS`. */
export function canvasScale(cssW: number, cssH: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  return Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssW * cssH)));
}

export const smoothstep = (p: number) => p * p * (3 - 2 * p);

/** The circle's radius at progress `p`, in art pixels. */
const radiusAt = (p: number) => 1550 * smoothstep(p) - 220;

/** The family picture's mask at progress `p`, for an art box `boxWidth`
 *  CSS px wide: opaque inside the circle, fading out across the feathered
 *  edge. At p = 1 it covers the whole art (the farthest corner is ~975 art
 *  px from the book; the opaque part reaches 1175). `dx`/`dy` move the
 *  centre, in CSS px, for an element that doesn't start at the art box's
 *  corner (the blurred backdrop). At p = 1 `full` is returned instead (so
 *  the backdrop, which reaches past the art, is covered too). */
export function revealMask(p: number, boxWidth: number, dx = 0, dy = 0, size?: { width: number; height: number }) {
  if (p >= 1) return 'linear-gradient(#000, #000)';
  const k = boxWidth / REVEAL_W;
  const cx = dx + BOOK_X * k;
  const cy = dy + BOOK_Y * k;
  // An element bigger than the art (the backdrop) may have corners beyond
  // the circle's reach at p = 1; the circle grows faster there so it still
  // covers them before the end, instead of them popping in at p = 1.
  let grow = 1;
  if (size) {
    const far = Math.max(Math.hypot(cx, cy), Math.hypot(size.width - cx, cy), Math.hypot(cx, size.height - cy), Math.hypot(size.width - cx, size.height - cy));
    grow = Math.max(1, far / ((radiusAt(1) - FEATHER) * k));
  }
  const r = radiusAt(p) * grow;
  const inner = Math.max(0, r - FEATHER) * k;
  const outer = Math.max(0, r + FEATHER) * k;
  return `radial-gradient(circle at ${cx}px ${cy}px, #000 ${inner}px, transparent ${outer}px)`;
}

/** The golden ring and sparkles at progress `p`, on a transparent canvas
 *  (blended `screen` over the art by CSS). */
export function drawRevealGlow(canvas: HTMLCanvasElement, p: number) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (p <= 0 || p >= 1) return;
  const k = canvas.width / REVEAL_W;
  ctx.setTransform(k, 0, 0, k, 0, 0);

  const r = radiusAt(p);
  // Only the square the ring can reach is touched.
  const reach = Math.max(0, r + 215);
  const x0 = Math.max(0, Math.floor(BOOK_X - reach));
  const y0 = Math.max(0, Math.floor(BOOK_Y - reach));
  const x1 = Math.min(REVEAL_W, Math.ceil(BOOK_X + reach));
  const y1 = Math.min(REVEAL_H, Math.ceil(BOOK_Y + reach));
  if (x1 <= x0 || y1 <= y0) return;

  ctx.globalAlpha = Math.min(1, Math.sin(p * Math.PI) * 2);
  const ring = ctx.createRadialGradient(BOOK_X, BOOK_Y, 0, BOOK_X, BOOK_Y, REACH);
  const stops: [number, string][] = [
    [-210, '#ffb12c00'],
    [-70, '#ffac4360'],
    [0, '#fff0a877'],
    [70, '#ffae542e'],
    [205, '#ef90f000'],
  ];
  for (const [offset, color] of stops) ring.addColorStop(Math.min(1, Math.max(0, (r + offset) / REACH)), color);
  ctx.fillStyle = ring;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);

  // Sparkles scattered along the ring; every 4th is an 8-point star.
  for (let i = 0; i < SPARKLES; i++) {
    const a = i * 2.39996;
    const d = r + 125 * Math.sin(i * 79);
    const u = BOOK_X + d * Math.cos(a);
    const v = BOOK_Y + d * Math.sin(a);
    if (d < 5 || u < 0 || u > REVEAL_W || v < 0 || v > REVEAL_H) continue;
    const s = 2 + 5 * Math.pow(Math.sin(i * 73 + p * 8), 4);
    const glow = ctx.createRadialGradient(u, v, 0, u, v, s * 4);
    glow.addColorStop(0, '#fffbe7');
    glow.addColorStop(0.22, '#ffcc4dbb');
    glow.addColorStop(1, '#ff990000');
    ctx.fillStyle = glow;
    ctx.fillRect(u - s * 4, v - s * 4, s * 8, s * 8);
    if (i % 4 === 0) {
      ctx.fillStyle = '#fff7d6';
      ctx.beginPath();
      for (let j = 0; j < 8; j++) {
        const z = j % 2 ? s * 0.34 : s * 1.9;
        ctx.lineTo(u + z * Math.cos((j * Math.PI) / 4), v + z * Math.sin((j * Math.PI) / 4));
      }
      ctx.fill();
    }
  }
}
