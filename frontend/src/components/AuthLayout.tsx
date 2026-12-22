import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from 'react';
import { preload } from 'react-dom';
import { AnimatePresence, motion, useIsPresent, useReducedMotion, type Variants } from 'framer-motion';
import { Eye, EyeOff } from 'lucide-react';
import { HomeLink, HomeLogoLink } from './HomeLink';
import { EASE_OUT } from './ui/motion';
import { canvasScale, drawRevealGlow, REVEAL_MS, revealMask } from './authArtReveal';
import childReadingArt from '../assets/auth/child-reading.webp';
import familyReadingArt from '../assets/auth/family-reading.webp';
import examChildArt from '../assets/auth/exam-child.webp';
import teacherClassArt from '../assets/auth/teacher-class.webp';
import partnerShopArt from '../assets/auth/partner-shop.webp';

/** Shared two-panel shell for every pre-login/auth screen (login, signup,
 *  forgot/reset password) — a panel on the left on desktop, stacked above the
 *  form on mobile.
 *
 *  Pages with an account kind (login, signup, forgot password) pass
 *  `artPanel`. From `lg` up that's an illustrated panel with a big greeting:
 *  the child art while "Uşaq" is picked, the family art otherwise (parent or
 *  nothing picked), and switching between them reveals the other art from
 *  the glowing book (`authArtReveal.ts`). Below `lg` it's only a slim logo
 *  row, with no art downloaded at all, so the form starts near the top.
 *  Other pages get the plain purple brand panel (eyebrow, title, stats from
 *  `lg` up; below `lg` a compact header).
 *
 *  The logo's drop-in and the heading's rise on page load are the screen's
 *  only entrance animation: pages don't add a second, delayed one to their
 *  form. */

/** Which illustration the art panel shows. `exam` is the exam panel's
 *  login (child accounts only), `teacher` the teacher pages and `partner`
 *  the partner pages: each one fixed picture, no kind switch. */
export type AuthArt = 'child' | 'family' | 'exam' | 'teacher' | 'partner';

/** The art panel's copy: a big greeting («Salam!», «Xoş gəlmisiniz!») and a
 *  short line under it. */
export type ArtPanelCopy = { art: AuthArt; title: string; subtitle: string };

const LG_QUERY = '(min-width: 64rem)';

function subscribeLg(onChange: () => void) {
  const mq = window.matchMedia(LG_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

/** True from Tailwind's `lg` up, where the panel is pinned at full height. */
function useIsLg() {
  return useSyncExternalStore(subscribeLg, () => window.matchMedia(LG_QUERY).matches, () => false);
}

/** Each picture's shape and where its highest head is.
 *  - `reading`: the child and family arts (both 1024 × 1536, the same
 *    layout: purple sky, a glowing book in a flower meadow), which share one
 *    placement so the switch between them lines up.
 *  - `exam`: the exam panel's curly-haired boy writing a checklist at his
 *    desk (1024 × 1536).
 *  `headTop` is the top of the highest head (hair included), as a share of
 *  the height, measured as the first row that differs from the sky, wisps
 *  included: child 435/1536 = 0.283, family 412/1536 = 0.268 (the father's
 *  hair), exam 626/1536 = 0.408 (a hair wisp). Each is set a little above,
 *  so whole-pixel rounding of the art box can't eat into the gap. `sky` is
 *  the top sky colour, shown wherever the art doesn't reach; the reading
 *  one sits between the child's top edge (#74478a) and the family's
 *  (#6c3f82), so it stays put while the kind is switched. */
type ArtSpec = { ratio: number; headTop: number; sky: string };
const READING_ART: ArtSpec = { ratio: 1024 / 1536, headTop: 0.262, sky: '#704386' };
const EXAM_ART: ArtSpec = { ratio: 1024 / 1536, headTop: 0.402, sky: '#633a76' };
/** The teacher showing two children a glowing armillary sphere over an
 *  open book (1024 × 1536). Its highest head is the teacher's hair bun,
 *  524/1536 = 0.341. */
const TEACHER_ART: ArtSpec = { ratio: 1024 / 1536, headTop: 0.336, sky: '#663d73' };
/** The potter handing a star voucher to a girl and a boy (1024 × 1536). Its
 *  highest heads are the girl's right pigtail and the potter's hair, both
 *  about 525/1536 = 0.342. */
const PARTNER_ART: ArtSpec = { ratio: 1024 / 1536, headTop: 0.336, sky: '#6c407e' };

/** Pictures that never switch (no reveal, no second layer). */
const SINGLE_ART: Partial<Record<AuthArt, { spec: ArtSpec; src: string }>> = {
  exam: { spec: EXAM_ART, src: examChildArt },
  teacher: { spec: TEACHER_ART, src: teacherClassArt },
  partner: { spec: PARTNER_ART, src: partnerShopArt },
};
/** Horizontal anchor, like `object-position: 50%`. */
const ART_ANCHOR_X = 0.5;
/** The share of the art's width that must stay in the panel (the family's
 *  faces), so a tall, narrow panel scales the art down rather than cropping
 *  a parent off the side. */
const ART_KEEP_X: [number, number] = [0.12, 0.84];
/** Space kept between the subtitle and the top of the highest head. */
const HEAD_GAP = 24;
/** The greeting shrinks to no less than this share of its size before an
 *  ellipsis takes over. */
const TITLE_MIN_SCALE = 0.7;
/** How far the blurred backdrop reaches past the panel's edges, so the blur
 *  doesn't fade to transparent inside the panel. */
const BACKDROP_BLEED = 48;

type ArtBox = {
  left: number;
  top: number;
  width: number;
  height: number;
  panelWidth: number;
  fillsWidth: boolean;
  reachesTop: boolean;
};

/** Keeps the greeting on one line: shrinks it toward `TITLE_MIN_SCALE` of
 *  its CSS size when it's too wide, then lets the ellipsis cut it. */
/** Space (CSS px) left free at the end of a fitted greeting. */
const FIT_MARGIN = 2;

function useFitOneLine(text: string) {
  const ref = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Fractional widths: scrollWidth/clientWidth are whole pixels, so a
    // line that overflows by a fraction of a pixel looked like it fit and
    // got an ellipsis. Measure the text itself and keep a small margin.
    const range = document.createRange();
    const textWidth = () => {
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width;
    };
    const fit = () => {
      el.style.fontSize = '';
      el.style.lineHeight = '';
      const avail = el.getBoundingClientRect().width - FIT_MARGIN;
      let width = textWidth();
      if (!avail || width <= avail) return;
      const cs = getComputedStyle(el);
      const base = parseFloat(cs.fontSize);
      const min = base * TITLE_MIN_SCALE;
      // Keep the line box at the full size, so a shrunk name doesn't move
      // the subtitle (and with it the art).
      el.style.lineHeight = cs.lineHeight;
      let size = Math.max(min, Math.floor(base * (avail / width) * 10) / 10);
      el.style.fontSize = `${size}px`;
      // Text doesn't scale exactly linearly (hinting, rounding), so step
      // down until it really fits or the floor is reached.
      width = textWidth();
      while (width > avail && size > min) {
        size = Math.max(min, Math.round((size - 0.5) * 10) / 10);
        el.style.fontSize = `${size}px`;
        width = textWidth();
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    document.fonts?.ready.then(fit).catch(() => {});
    return () => ro.disconnect();
  }, [text]);
  return ref;
}

/** Where the art goes: anchored bottom, as big as `cover` would make it but
 *  never so big that a head rises under the greeting or a face leaves the
 *  panel. When it's held back, the panel's sky colour and a blurred copy of
 *  the art fill the rest. */
function placeArt(spec: ArtSpec, panelW: number, panelH: number, copyBottom: number): ArtBox {
  const coverH = Math.max(panelH, panelW / spec.ratio);
  const headRoomH = (panelH - copyBottom - HEAD_GAP) / (1 - spec.headTop);
  const keepH = panelW / (ART_KEEP_X[1] - ART_KEEP_X[0]) / spec.ratio;
  // Whole CSS pixels: a fractional box is resampled at a different
  // sub-pixel offset once the browser composites it on its own layer (as
  // it does while the reveal runs), so the art would shift by a fraction
  // of a pixel at the start and end of every switch.
  const height = Math.round(Math.max(panelH * 0.4, Math.min(coverH, headRoomH, keepH)));
  const width = Math.round(height * spec.ratio);
  const centred = (panelW - width) * ART_ANCHOR_X;
  const left = Math.round(Math.min(Math.max(centred, -ART_KEEP_X[0] * width), panelW - ART_KEEP_X[1] * width));
  return {
    left,
    top: Math.round(panelH) - height,
    width,
    height,
    panelWidth: panelW,
    fillsWidth: left <= 0.5 && left + width >= panelW - 0.5,
    reachesTop: height >= panelH - 0.5,
  };
}

/** Fades the sharp art's edges into what's behind it, where it doesn't
 *  reach the panel's edge. */
function edgeMask(art: ArtBox): CSSProperties {
  const layers: string[] = [];
  if (!art.fillsWidth) layers.push('linear-gradient(to right, transparent, #000 9%, #000 91%, transparent)');
  if (!art.reachesTop) layers.push('linear-gradient(to bottom, transparent, #000 12%)');
  if (!layers.length) return {};
  const image = layers.join(', ');
  return layers.length > 1
    ? { maskImage: image, WebkitMaskImage: image, maskComposite: 'intersect', WebkitMaskComposite: 'source-in' }
    : { maskImage: image, WebkitMaskImage: image };
}

/** Runs the child ↔ family reveal. The art is always the two `<img>`s: the
 *  family one is shown (opacity 1) through a CSS mask that follows the
 *  circle while switching, with no mask at rest, so the first and last
 *  frames are the resting images exactly. The glow canvas is drawn only
 *  while switching (cleared, but kept in place, at rest). No React state changes per frame, and no
 *  frame loop while idle. Until both images are decoded (or under reduced
 *  motion) a switch is instant. */
function useArtReveal(target: 0 | 1, box: ArtBox | null, reduceMotion: boolean, active: boolean) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const familyImgRef = useRef<HTMLImageElement>(null);
  const familyBackdropRef = useRef<HTMLImageElement>(null);
  const engine = useRef({
    progress: target as number,
    target: target as number,
    frame: 0,
    last: 0,
    ready: false,
    boxWidth: 0,
    boxLeft: 0,
    backdropSize: { width: 0, height: 0 },
  });

  // Shows the rest state, or the frame mid-switch.
  const paint = () => {
    const e = engine.current;
    const canvas = canvasRef.current;
    const family = familyImgRef.current;
    const p = e.progress;
    const moving = p > 0 && p < 1 && e.boxWidth > 0;
    // The family picture is always drawn through the circle's mask, at rest
    // too (empty at p = 0, covering everything at p = 1), so the browser
    // renders it the same way before, during and after a switch.
    if (family) {
      const mask = e.boxWidth > 0 ? revealMask(p, e.boxWidth) : '';
      family.style.maskImage = mask;
      family.style.setProperty('-webkit-mask-image', mask);
      family.style.opacity = mask || p >= 1 ? '1' : '0';
    }
    // The blurred backdrop beside the art follows the same circle.
    const backdrop = familyBackdropRef.current;
    if (backdrop) {
      const mask = e.boxWidth > 0 ? revealMask(p, e.boxWidth, e.boxLeft + BACKDROP_BLEED, 0, e.backdropSize) : '';
      backdrop.style.maskImage = mask;
      backdrop.style.setProperty('-webkit-mask-image', mask);
      backdrop.style.opacity = mask || p >= 1 ? '1' : '0';
    }
    // The canvas stays in place (cleared) at rest: showing and hiding it
    // changes how the browser composites the art, which made the first and
    // last frames differ from the resting picture.
    if (canvas) drawRevealGlow(canvas, moving ? p : 0);
  };

  // Decode both images once, here only (from lg up).
  useLayoutEffect(() => {
    const e = engine.current;
    // A single picture never switches: nothing to decode or animate.
    if (!active) return;
    const imgs = [childReadingArt, familyReadingArt].map((src) => {
      const img = new Image();
      img.src = src;
      return img;
    }) as [HTMLImageElement, HTMLImageElement];
    let live = true;
    Promise.all(imgs.map((i) => i.decode()))
      .then(() => {
        if (live) e.ready = true;
      })
      .catch(() => {});
    paint();
    return () => {
      live = false;
      cancelAnimationFrame(e.frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);

  // Size the glow canvas's backing store to the art box (crisp, capped).
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !box) return;
    engine.current.boxWidth = box.width;
    engine.current.boxLeft = box.left;
    engine.current.backdropSize = { width: box.panelWidth + 2 * BACKDROP_BLEED, height: box.height + BACKDROP_BLEED };
    const scale = canvasScale(box.width, box.height);
    const w = Math.max(1, Math.round(box.width * scale));
    const h = Math.max(1, Math.round(box.height * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- paint reads refs only
  }, [box?.width, box?.height, box?.left, box?.panelWidth]);

  // Move toward the target.
  useLayoutEffect(() => {
    const e = engine.current;
    e.target = target;
    cancelAnimationFrame(e.frame);
    if (!e.ready || reduceMotion) {
      e.progress = target;
      paint();
      return;
    }
    if (e.progress === target) return;
    const tick = (now: number) => {
      const dt = Math.min(64, now - e.last);
      e.last = now;
      const step = dt / REVEAL_MS;
      const left = e.target - e.progress;
      e.progress += Math.sign(left) * Math.min(Math.abs(left), step);
      paint();
      if (e.progress !== e.target) e.frame = requestAnimationFrame(tick);
    };
    e.last = performance.now();
    e.frame = requestAnimationFrame(tick);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- paint reads refs only
  }, [target, reduceMotion]);

  return { canvasRef, familyImgRef, familyBackdropRef };
}

/** How the greeting changes when the kind is switched: the old lines lift
 *  away with a little blur, the new ones rise into place as it clears, the
 *  subtitle a beat after the title. Reduced motion: a short fade only. */
const COPY_SWAP: Variants = {
  hidden: { opacity: 0, y: 8, filter: 'blur(6px)' },
  shown: (i: number) => ({
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: { duration: 0.52, ease: EASE_OUT, delay: 0.12 + i * 0.1 },
  }),
  gone: { opacity: 0, y: -8, filter: 'blur(4px)', transition: { duration: 0.29, ease: [0.4, 0, 1, 1] } },
};
const COPY_SWAP_REDUCED: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: 0.12 } },
  gone: { opacity: 0, transition: { duration: 0.1 } },
};

/** The greeting and the line under it. */
function ArtCopy({ title, subtitle, variants }: { title: string; subtitle: string; variants: Variants }) {
  const titleRef = useFitOneLine(title);
  // The leaving copy stays on screen while it fades; hide it from screen
  // readers so there is only ever one heading to read.
  const leaving = !useIsPresent();
  return (
    <>
      <motion.h1
        ref={titleRef}
        aria-hidden={leaving || undefined}
        variants={variants}
        custom={0}
        className="overflow-x-clip overflow-y-visible text-ellipsis whitespace-nowrap font-display text-[clamp(36px,min(3.7vw,6.4vh),64px)] font-bold leading-[1.1] tracking-tight"
      >
        {title}
      </motion.h1>
      {/* Always two lines tall (every kind's subtitle fits in two), so the
          art is placed the same for every kind and nothing moves when the
          kind is switched. */}
      <motion.p
        aria-hidden={leaving || undefined}
        variants={variants}
        custom={1}
        className="mt-2 min-h-[2lh] text-balance text-[clamp(19px,min(1.7vw,3vh),30px)] font-medium leading-snug text-white/95"
      >
        {subtitle}
      </motion.p>
    </>
  );
}

/** The illustrated panel (lg and up): full-bleed art, the wordmark top-left,
 *  and a big centred greeting that never sits on anyone's head. */
function ArtPanel({ copy, entrance }: { copy: ArtPanelCopy; entrance: boolean }) {
  const reduceMotion = !!useReducedMotion();
  const sectionRef = useRef<HTMLElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const [art, setArt] = useState<ArtBox | null>(null);
  // The exam, teacher and partner panels show one picture: no family layers, no reveal.
  const single = SINGLE_ART[copy.art];
  const exam = !!single;
  const spec = single?.spec ?? READING_ART;
  const baseArt = single?.src ?? childReadingArt;
  const { canvasRef, familyImgRef, familyBackdropRef } = useArtReveal(copy.art === 'family' ? 1 : 0, art, reduceMotion, !exam);

  useLayoutEffect(() => {
    const section = sectionRef.current;
    const copyBox = copyRef.current;
    if (!section || !copyBox) return;
    const measure = () => {
      const panelW = section.clientWidth;
      if (!panelW) return;
      // Layout box, not the on-screen one, so the heading's entrance offset
      // doesn't count. The copy box ends where the subtitle does.
      const next = placeArt(spec, panelW, section.clientHeight, copyBox.offsetTop + copyBox.offsetHeight);
      setArt((prev) =>
        prev &&
        Math.abs(prev.width - next.width) < 0.5 &&
        Math.abs(prev.top - next.top) < 0.5 &&
        Math.abs(prev.left - next.left) < 0.5 &&
        prev.panelWidth === next.panelWidth
          ? prev
          : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(section);
    ro.observe(copyBox);
    return () => ro.disconnect();
  }, [spec]);

  const backdrop = (src: string, ref?: Ref<HTMLImageElement>) =>
    art && (
      // The art stretched to the panel's width at the same height, so its
      // hills and grass line up with the sharp art's; blurred.
      <img
        ref={ref}
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        style={{
          visibility: art.fillsWidth ? 'hidden' : undefined,
          left: -BACKDROP_BLEED,
          width: art.panelWidth + 2 * BACKDROP_BLEED,
          top: art.top,
          height: art.height + BACKDROP_BLEED,
        }}
        className="pointer-events-none absolute max-w-none select-none object-fill blur-2xl"
      />
    );

  // The heading swaps when the copy's kind changes, not on every keystroke
  // of a typed name.
  const copyKey = `${copy.art}|${copy.subtitle}`;

  return (
    <section ref={sectionRef} style={{ backgroundColor: spec.sky }} className="relative h-full w-full overflow-hidden">
      {/* Decorative: the heading carries the meaning. */}
      {backdrop(baseArt)}
      {!exam && backdrop(familyReadingArt, familyBackdropRef)}
      <div
        aria-hidden
        className={`pointer-events-none absolute ${art ? '' : 'invisible'}`}
        style={art ? { left: art.left, top: art.top, width: art.width, height: art.height, ...edgeMask(art) } : undefined}
      >
        <img src={baseArt} alt="" fetchPriority={copy.art === 'family' ? 'low' : 'high'} draggable={false} className="absolute inset-0 size-full max-w-none select-none" />
        {!exam && (
          <>
            <img
              ref={familyImgRef}
              src={familyReadingArt}
              alt=""
              fetchPriority={copy.art === 'family' ? 'high' : 'low'}
              draggable={false}
              className="absolute inset-0 size-full max-w-none select-none"
            />
            <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 size-full mix-blend-screen" />
          </>
        )}
      </div>
      {/* A soft darker band at the top so the white text keeps its contrast
          on the lighter parts of the sky. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-2/5 bg-gradient-to-b from-[#3a1592]/45 to-transparent" />

      <div ref={copyRef} className="relative z-10 flex flex-col px-12 pt-12 xl:px-16 xl:pt-14">
        <motion.div
          initial={entrance ? { opacity: 0, y: -8 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          className="self-start"
        >
          <HomeLogoLink height={36} variant="dark" />
        </motion.div>
        <motion.div
          initial={entrance ? { opacity: 0, y: 12 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.05, ease: EASE_OUT }}
          className="relative mt-[clamp(16px,4vh,44px)] text-center text-white [text-shadow:0_2px_14px_rgba(38,10,96,0.45)]"
        >
          <AnimatePresence initial={false} mode="popLayout">
            {/* The leaving copy is taken out of flow (popLayout) and overlaps
                the new one in place, so nothing below it moves. */}
            <motion.div key={copyKey} initial="hidden" animate="shown" exit="gone" variants={{ hidden: {}, shown: {}, gone: {} }}>
              <ArtCopy title={copy.title} subtitle={copy.subtitle} variants={reduceMotion ? COPY_SWAP_REDUCED : COPY_SWAP} />
            </motion.div>
          </AnimatePresence>
        </motion.div>
      </div>
    </section>
  );
}

export default function AuthLayout({
  eyebrow,
  title,
  description,
  stats,
  artPanel,
  children,
}: {
  eyebrow?: string;
  title: string;
  description: string;
  stats?: { number: string; label: string }[];
  /** On pages that have an account kind (login, signup, forgot password):
   *  the illustrated panel's art and greeting (lg and up; below lg only a
   *  logo row). Leave it out for the plain brand panel. */
  artPanel?: ArtPanelCopy;
  children: ReactNode;
}) {
  const isLg = useIsLg();
  const reduceMotion = useReducedMotion();
  const entrance = !reduceMotion;

  // Only from lg up, where the art shows: the shown one first.
  if (artPanel && isLg) {
    const single = SINGLE_ART[artPanel.art];
    if (single) {
      preload(single.src, { as: 'image', fetchPriority: 'high' });
    } else {
      preload(childReadingArt, { as: 'image', fetchPriority: artPanel.art === 'child' ? 'high' : 'low' });
      preload(familyReadingArt, { as: 'image', fetchPriority: artPanel.art === 'family' ? 'high' : 'low' });
    }
  }

  return (
    <div className="flex min-h-dvh w-full flex-col bg-surface lg:flex-row">
      {artPanel && !isLg ? (
        // Phones and tablets: just the wordmark above the form.
        <header className="px-6 pt-5 sm:px-10 sm:pt-6">
          <h1 className="sr-only">{artPanel.title}</h1>
          <motion.div
            initial={entrance ? { opacity: 0, y: -8 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: EASE_OUT }}
            className="mx-auto flex w-full max-w-md items-center justify-between gap-3"
          >
            <HomeLogoLink height={28} />
            <HomeLink />
          </motion.div>
        </header>
      ) : (
        // From lg up the panel is pinned to the viewport (sticky, full
        // height), so it always fills the screen's height while a long form
        // scrolls.
        <div className="relative w-full shrink-0 overflow-hidden bg-primary lg:sticky lg:top-0 lg:h-dvh lg:w-[42%] lg:self-start">
          {artPanel ? (
            // A fresh panel when moving between a single-picture login (exam,
            // teacher) and the normal one, since they use different pictures
            // and placement.
            <ArtPanel key={SINGLE_ART[artPanel.art] ? artPanel.art : 'reading'} copy={artPanel} entrance={entrance} />
          ) : (
            <section className="relative flex w-full flex-col justify-between overflow-hidden bg-primary px-6 py-6 sm:px-12 sm:py-8 lg:h-full lg:overflow-y-auto lg:px-16 lg:py-14">
              <motion.div
                initial={entrance ? { opacity: 0, y: -8 } : false}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: EASE_OUT }}
                className="relative z-10 flex items-center justify-between gap-3"
              >
                <HomeLogoLink height={36} variant="dark" />
                {/* Below lg the way home sits here; from lg up it's at the
                    form column's top-left. */}
                <HomeLink tone="dark" className="lg:hidden" />
              </motion.div>

              <motion.div
                initial={entrance ? { opacity: 0, y: 12 } : false}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, delay: 0.05, ease: EASE_OUT }}
                className="relative z-10 max-w-lg pt-5 sm:pt-8 lg:py-0"
              >
                {eyebrow && (
                  <p className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1 text-caption font-bold uppercase tracking-[1.4px] text-white/70">
                    {eyebrow}
                  </p>
                )}
                <h1 className={`${eyebrow ? 'mt-3 lg:mt-5' : ''} font-display text-h2 font-semibold leading-[1.15] text-white lg:text-display lg:leading-[1.1]`}>
                  {title}
                </h1>
                <p className="mt-5 hidden text-body-lg leading-relaxed text-white/70">{description}</p>
              </motion.div>

              {stats && (
                <div className="relative z-10 hidden flex-wrap gap-8 sm:gap-10 lg:flex">
                  {stats.map((stat) => (
                    <div key={stat.label}>
                      <p className="font-display text-[26px] font-semibold tabular-nums text-white">{stat.number}</p>
                      <p className="mt-0.5 text-body-sm text-white/60">{stat.label}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      <section
        // With a kind switch the form is top-aligned from lg up too, so the
        // switch stays under the pointer when the form below it changes
        // height; without one it's centred, as before.
        className={`relative flex w-full flex-1 items-start justify-center bg-surface px-6 sm:px-10 ${
          artPanel ? 'pt-6 pb-8 sm:pt-8 sm:pb-12 lg:pt-[clamp(88px,14vh,160px)]' : 'py-8 sm:py-12 lg:items-center lg:py-20'
        }`}
      >
        {/* From lg up: pinned to the column's top-left, out of flow, so the
            form (and the kind switch) doesn't move. */}
        {isLg && <HomeLink className="absolute top-6 left-8 xl:left-10" />}
        <div className="w-full max-w-md">{children}</div>
      </section>
    </div>
  );
}

/** The eye button inside a password field (the field needs `pr-12`). A 44px
 *  target with a name, and `aria-pressed` saying whether the password shows.
 *  `tone="dark"` is for the dark admin, partner and teacher login cards. */
export function PasswordToggle({
  shown,
  onToggle,
  tone = 'light',
}: {
  shown: boolean;
  onToggle: () => void;
  tone?: 'light' | 'dark';
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={shown ? 'Şifrəni gizlət' : 'Şifrəni göstər'}
      aria-pressed={shown}
      className={`absolute right-0.5 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-sm transition-colors ${
        tone === 'dark' ? 'text-white/50 hover:text-white/80' : 'text-text-400 hover:text-text-700'
      }`}
    >
      {shown ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
    </button>
  );
}

/** The error box under an auth form. `role="alert"` so it is read out when a
 *  submit fails. */
export function AuthError({ error, tone = 'light' }: { error: string; tone?: 'light' | 'dark' }) {
  if (!error) return null;
  return (
    <motion.p
      role="alert"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.15, ease: EASE_OUT }}
      className={
        tone === 'dark'
          ? 'rounded-xl bg-red-500/15 px-4 py-2.5 text-body-sm font-medium text-red-300'
          : 'mt-4 rounded-sm bg-error-tint px-4 py-2.5 text-body-sm font-medium text-error'
      }
    >
      {error}
    </motion.p>
  );
}
