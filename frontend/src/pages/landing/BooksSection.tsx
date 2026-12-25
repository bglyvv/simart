import { useEffect, useRef, useState } from 'react';
import landingData from '../../data/landingBooks.json';
import { fetchBooks } from '../../lib/bookService';
import { initBookJourney, journeyHeight } from './bookJourney';
import { arrangeForArch, toEngineBook } from './engineBooks';
import { BOOKS_MARKUP } from './markup';
import coverKicikAstronavt from '../../assets/books/kicik-astronavt.jpg';
import coverTebiyatinSirleri from '../../assets/books/tebiyatin-sirleri.jpg';
import coverDostlugunGucu from '../../assets/books/dostlugun-gucu.jpg';
import coverDenizMacerasi from '../../assets/books/deniz-macerasi.jpg';
import coverAgilliKesflar from '../../assets/books/agilli-kesflar.jpg';

const COVERS: Record<string, string> = {
  'kicik-astronavt': coverKicikAstronavt,
  'tebiyatin-sirleri': coverTebiyatinSirleri,
  'dostlugun-gucu': coverDostlugunGucu,
  'deniz-macerasi': coverDenizMacerasi,
  'agilli-kesflar': coverAgilliKesflar,
};

const BOOKS_TIMEOUT_MS = 5000;
/** Longest the loader waits for cover images after the book list arrives — a
 * slow image then just finishes loading in place. */
const COVERS_TIMEOUT_MS = 6000;

/** Resolves once every image has loaded or failed, or after timeoutMs. */
function preloadImages(urls: string[], timeoutMs: number): Promise<void> {
  const all = Promise.all(
    urls.map(
      (url) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = img.onerror = () => resolve();
          img.src = url;
        }),
    ),
  ).then(() => undefined);
  return Promise.race([all, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
}

function bundledBooks() {
  return landingData.books.map((b) => ({ ...b, cover: COVERS[b.id] }));
}

/**
 * The book shelf at the bottom of the landing page. The markup and animation
 * engine come from the supplied reference (simart-book-journey.html); see
 * bookJourney.ts for what was changed to fit it into the app. The markup is a
 * static, trusted constant; book text is escaped by the engine.
 *
 * Books come from GET /api/books (managed at /admin/books), asked for as soon
 * as the page opens. If that fails, returns nothing, or is slower than
 * BOOKS_TIMEOUT_MS, the bundled landingBooks.json books are shown instead.
 *
 * The section has its full height from the start, corrected when the list
 * arrives, so nothing below it moves later. The engine and the covers wait
 * until the visitor is near. While books or covers are missing, the reading
 * robot stands on the shelf (`is-loading`) and the engine runs hidden, only to
 * lay the shelf out. The page itself is never locked.
 */
export default function BooksSection() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), BOOKS_TIMEOUT_MS);
    /** Runs a change that can resize the section. A visitor already past it stays where they are. */
    const keepPlace = (change: () => void) => {
      const journey = root.querySelector<HTMLElement>('#journey')!;
      const gap = journey.getBoundingClientRect().bottom - window.innerHeight;
      change();
      if (gap >= -1) return;
      const moved = journey.getBoundingClientRect().bottom - window.innerHeight - gap;
      if (moved) window.scrollBy({ top: moved, behavior: 'instant' });
    };
    const setHeight = (books: object[]) =>
      keepPlace(() => root.querySelector<HTMLElement>('#journey')!.style.setProperty('--jh', journeyHeight(books, landingData.stores)));
    setHeight(bundledBooks());

    let listKnown = false;
    const apiBooks = fetchBooks(controller.signal)
      // The API returns the admin's order; #1 goes in the centre of the shelf.
      .then((books) => (books.length ? arrangeForArch(books.map(toEngineBook)) : null))
      .catch(() => null)
      .then((books) => {
        clearTimeout(timeout);
        listKnown = true;
        if (books && !cancelled) setHeight(books);
        return books;
      });

    async function start(root: HTMLElement) {
      const run = (books: object[]) =>
        keepPlace(() => {
          dispose?.();
          dispose = initBookJourney(root, books, landingData.stores);
        });
      if (!listKnown) run(bundledBooks());
      const books = (await apiBooks) ?? bundledBooks();
      if (cancelled) return;
      run(books);
      await preloadImages(books.map((b) => b.cover).filter(Boolean), COVERS_TIMEOUT_MS);
      if (!cancelled) setLoading(false);
    }

    const near = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        near.disconnect();
        void start(root);
      },
      { rootMargin: '120% 0px' },
    );
    near.observe(root);

    return () => {
      cancelled = true;
      near.disconnect();
      clearTimeout(timeout);
      controller.abort();
      dispose?.();
    };
  }, []);

  return <div ref={rootRef} className={loading ? 'hm-books is-loading' : 'hm-books'} dangerouslySetInnerHTML={{ __html: BOOKS_MARKUP }} />;
}
