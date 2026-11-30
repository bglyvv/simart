import type { NavigateFunction } from 'react-router-dom';

/**
 * Click handling for the static markup of the public pages (landing, About):
 * - `data-route` links navigate in-app. A link to the page you're already on
 *   scrolls to the top instead.
 * - `data-scroll` links smooth-scroll to the section with that id ("top" or a
 *   missing id scrolls to the top).
 * - Placeholder store links ("#") do nothing.
 * - The header's burger button (phones) opens/closes the menu; any other
 *   click closes it.
 */
export function handleSiteLinkClick(e: MouseEvent, root: HTMLElement, navigate: NavigateFunction) {
  const target = e.target as HTMLElement;

  // Phone burger menu: the button toggles it; any other click closes it
  // (a link inside it still goes on to navigate below).
  const menuButton = root.querySelector<HTMLButtonElement>('.menu-btn');
  if (menuButton && target.closest('.menu-btn')) {
    setMenuOpen(root, menuButton.getAttribute('aria-expanded') !== 'true');
    return;
  }
  const clickOnMenuPadding = !!target.closest('.mobile-menu') && !target.closest('.mobile-menu a');
  if (menuButton?.getAttribute('aria-expanded') === 'true' && !clickOnMenuPadding) setMenuOpen(root, false);

  const routeLink = target.closest<HTMLAnchorElement>('a[data-route]');
  if (routeLink) {
    e.preventDefault();
    const href = routeLink.getAttribute('href')!;
    if (href === window.location.pathname) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    navigate(href);
    return;
  }

  const scrollLink = target.closest<HTMLElement>('[data-scroll]');
  if (scrollLink) {
    e.preventDefault();
    const id = scrollLink.dataset.scroll;
    const section = id && id !== 'top' ? root.querySelector(`#${id}`) : null;
    if (section) section.scrollIntoView({ behavior: 'smooth' });
    else window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  const store = target.closest('a.store');
  if (store && store.getAttribute('href') === '#') e.preventDefault();
}

/** Opens or closes the phone burger menu in the public pages' header. */
export function setMenuOpen(root: HTMLElement, open: boolean) {
  const button = root.querySelector<HTMLButtonElement>('.menu-btn');
  const menu = root.querySelector<HTMLElement>('.mobile-menu');
  if (!button || !menu) return;
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-label', open ? 'Menyunu bağla' : 'Menyunu aç');
  menu.hidden = !open;
}
