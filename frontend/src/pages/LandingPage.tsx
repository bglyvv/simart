import { useEffect, useRef } from 'react';
import { MotionConfig } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import './LandingPage.css';
import './landing/home.css';
import landing from '../data/landing.json';
import logoOnDark from '../assets/simart-logo-on-dark.png';
import BooksSection from './landing/BooksSection';
import HeroVideo from './landing/HeroVideo';
import LatestVideos from './landing/LatestVideos';
import { siteHeader } from './landing/markup';
import { handleSiteLinkClick } from './landing/siteLinks';

const HEADER = siteHeader('home', logoOnDark);

/** The header lies transparent on the hero. Further down it is a solid bar
 * that steps aside while the visitor scrolls down or a book is being read, and
 * comes back when they scroll up. */
function trackHeader(root: HTMLElement): () => void {
  const topbar = root.querySelector<HTMLElement>('#topbar')!;
  const journey = root.querySelector<HTMLElement>('#journey')!;
  let last = window.scrollY;
  let raf = 0;
  function update() {
    raf = 0;
    const y = window.scrollY;
    const top = y <= 40;
    topbar.classList.toggle('is-solid', !top);
    const r = journey.getBoundingClientRect();
    const reading = r.top < -8 && r.bottom > window.innerHeight * 1.2;
    const menuOpen = topbar.querySelector('.menu-btn')?.getAttribute('aria-expanded') === 'true';
    if (top || menuOpen) topbar.classList.remove('is-hidden');
    else if (reading || y > last + 4) topbar.classList.add('is-hidden');
    else if (y < last - 4) topbar.classList.remove('is-hidden');
    last = y;
  }
  const onScroll = () => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  update();
  window.addEventListener('scroll', onScroll, { passive: true });
  return () => {
    cancelAnimationFrame(raf);
    window.removeEventListener('scroll', onScroll);
  };
}

/** Public landing page, shown at "/" to everyone: the intro film, the newest
 * animations and podcasts, the book shelf. Copy is in src/data/landing.json. */
export default function LandingPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // Arriving from another page in the SPA keeps its scroll position.
    window.scrollTo(0, 0);
    const untrackHeader = trackHeader(root);
    const onClick = (e: MouseEvent) => handleSiteLinkClick(e, root, navigate);
    root.addEventListener('click', onClick);
    return () => {
      untrackHeader();
      root.removeEventListener('click', onClick);
    };
  }, [navigate]);

  return (
    <MotionConfig reducedMotion="user">
      <div ref={rootRef} className="landing-page home-page">
        <div dangerouslySetInnerHTML={{ __html: HEADER }} />
        <main id="top">
          <HeroVideo />
          <LatestVideos />
          <BooksSection />
        </main>
        <footer className="hm-footer">
          <div className="hm-wrap">
            <img src={logoOnDark} alt="SİMART" width={800} height={312} loading="lazy" />
            <small>{landing.footer}</small>
          </div>
        </footer>
      </div>
    </MotionConfig>
  );
}
