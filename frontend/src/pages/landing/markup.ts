import simartLogo from '../../assets/simart-logo.png';
import readingRobot from '../../assets/reading-robot.webp';
import nightSky from '../../assets/landing/night-sky.webp';
import { WAVE } from './waveMarkup';

// Static markup for the public pages. The book stage comes from the reference
// page (simart-book-journey.html); the header is shared by all public pages
// and the footer by /haqqinda and /elaqe (the landing page has its own dark
// one). Link hook, handled by siteLinks.ts: data-route (in-app navigation
// without a full page reload).

type PublicPage = 'home' | 'about' | 'contact';

function navLinks(active: PublicPage): string {
  const link = (page: PublicPage, href: string, label: string) =>
    `<a href="${href}" data-route${active === page ? ' class="active" aria-current="page"' : ''}>${label}</a>`;
  return link('home', '/', 'Ana səhifə') + link('about', '/haqqinda', 'Haqqında') + link('contact', '/elaqe', 'Əlaqə');
}

export function siteHeader(active: PublicPage, logo: string = simartLogo): string {
  return `
<header class="topbar" id="topbar">
  <a class="brand" href="/" data-route aria-label="SİMART ana səhifə">
    <img src="${logo}" alt="SİMART" width="800" height="312">
  </a>
  <nav class="nav" aria-label="Əsas menyu">${navLinks(active)}</nav>
  <div class="actions">
    <a class="btn-login" href="/daxil-ol" data-route>Daxil ol</a>
    <button class="menu-btn" type="button" aria-label="Menyunu aç" aria-expanded="false" aria-controls="mobileMenu"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="menu-open" d="M4 7h16M4 12h16M4 17h16"/><path class="menu-close" d="M6 6l12 12M18 6 6 18"/></svg></button>
  </div>
  <nav class="mobile-menu" id="mobileMenu" aria-label="Əsas menyu" hidden>${navLinks(active)}</nav>
</header>`;
}

export const SITE_FOOTER = `
  <footer class="site-footer">
    <img src="${simartLogo}" alt="SİMART" width="800" height="312">
    <small>© 2026 SİMART. Bütün hüquqlar qorunur.</small>
  </footer>
`;

export const BOOKS_MARKUP = `
  <section class="journey" id="journey" aria-labelledby="booksTitle">
    <div class="hm-wave is-top" style="color:#f7edf4" aria-hidden="true">${WAVE}</div>
    <div class="stage" id="stage">
      <img class="bg" src="${nightSky}" alt="" width="1672" height="941" loading="lazy" decoding="async">
      <div class="platform" id="platform"></div>

      <div class="hero" id="hero">
        <h2 id="booksTitle">Hər kitab, yeni bir dünya.</h2>
        <p>Uşaqlar və ailələr üçün seçilmiş kitabları kəşf et.</p>
      </div>

      <div class="shelf" id="shelf"></div>
      <div class="book-loader" id="loader" role="status"><img src="${readingRobot}" alt="Kitablar yüklənir" loading="lazy"></div>

      <div class="arc" id="arc" role="group" aria-roledescription="karusel" aria-label="Seçilmiş kitablar"></div>

      <button class="arrow" id="prev" type="button" aria-label="Əvvəlki kitab"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5 8 12l7 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <button class="arrow" id="next" type="button" aria-label="Növbəti kitab"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>

      <div class="cta" id="cta">
        <button class="hm-gold" id="explore" type="button">Kitabı kəşf et <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12H21M14 5L21 12L14 19"/></svg></button>
        <div class="dots" id="dots" role="tablist" aria-label="Kitab seçimi"></div>
        <div class="hint"><span id="hintText">Aşağı sürüşdür</span> <span id="hintArrow">↓</span></div>
      </div>

      <div class="book-anchor" id="anchor">
        <div class="book" id="book" aria-hidden="true">
          <div class="spine spine-front" id="spineF"></div>
          <div class="spine spine-back" id="spineB"></div>
          <div class="block-l"><div class="bf bottom"></div><div class="bf outer"></div><div class="sheet" style="--k:.17"></div><div class="sheet" style="--k:.34"></div><div class="sheet" style="--k:.51"></div><div class="sheet" style="--k:.68"></div><div class="sheet" style="--k:.85"></div></div>

          <!-- base = back board + remaining pages + the last right-hand page.
               The page leaves between base and leaf0 are generated per book. -->
          <div class="leaf base" id="base">
            <div class="face board"></div>
            <div class="block-r"><div class="bf bottom"></div><div class="bf outer"></div><div class="sheet" style="--k:.17"></div><div class="sheet" style="--k:.34"></div><div class="sheet" style="--k:.51"></div><div class="sheet" style="--k:.68"></div><div class="sheet" style="--k:.85"></div></div>
            <div class="face page front" id="pgLast"></div>
            <div class="face backcover" id="pgBack"></div>
          </div>
          <div class="leaf" id="leaf0"><div class="face cover-front"></div><div class="face cover-back"></div><div class="face page back endsheet" id="pgEnd"></div></div>
        </div>
      </div>

      <button class="back-to" id="backTo" type="button">↑ Kitablara qayıt</button>
      <div class="swipe-hint" id="swipeHint"><b>←</b> Səhifəni çevirmək üçün sürüşdür</div>
      <div class="book-nav" id="bookNav" role="group" aria-label="Səhifələr">
        <button class="nb" id="bPrev" type="button" aria-label="Əvvəlki səhifə"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5 8 12l7 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div class="steps" id="steps"></div>
        <button class="nb" id="bNext" type="button" aria-label="Növbəti səhifə"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </div>
      <p class="sr" id="live" aria-live="polite"></p>
    </div>
  </section>
`;
