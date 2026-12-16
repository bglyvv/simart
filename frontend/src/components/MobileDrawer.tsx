import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';
import { AnimatePresence, motion, useIsPresent } from 'framer-motion';
import { DRAWER_SPRING, EASE_OUT } from './ui/motion';
import { focusableIn, trapTab, useEscapeToClose, useFocusOnOpen, useScrollLock } from './ui/useOverlay';

/** The phone slide-over menu shared by the family Sidebar, AdminSidebar and
 *  TeacherShell (hidden from md up). A real dialog: Escape and a tap on the
 *  dimmed page close it, focus goes to the first link and back to the
 *  hamburger afterwards, Tab stays inside, the page doesn't scroll behind
 *  it, and it closes by itself when the route changes. The panel is a
 *  no-bounce spring, so a quick open-close turns around mid-way. */
export default function MobileDrawer({
  open,
  onClose,
  label = 'Menyu',
  children,
}: {
  open: boolean;
  onClose: () => void;
  label?: string;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useEscapeToClose(open, onClose);
  useScrollLock(open);
  useFocusOnOpen(open, panelRef, (panel) => panel.querySelector<HTMLElement>('a[href]') ?? focusableIn(panel)[0]);

  // Close on navigation (a link inside, the browser's back button, a
  // redirect), not only on a click inside the drawer.
  const { pathname } = useLocation();
  const lastPath = useRef(pathname);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    onCloseRef.current();
  }, [pathname]);

  return (
    <AnimatePresence>
      {open && (
        <DrawerLayer panelRef={panelRef} onClose={onClose} label={label}>
          {children}
        </DrawerLayer>
      )}
    </AnimatePresence>
  );
}

function DrawerLayer({
  panelRef,
  onClose,
  label,
  children,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  // Closing: the dimmed layer stops catching taps at once.
  const isPresent = useIsPresent();
  return (
    <div className="fixed inset-0 z-40 md:hidden" style={{ pointerEvents: isPresent ? 'auto' : 'none' }}>
      <motion.div
        className="absolute inset-0 bg-text-900/40"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.25, ease: EASE_OUT } }}
        exit={{ opacity: 0, transition: { duration: 0.2, ease: EASE_OUT } }}
        onClick={onClose}
      />
      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={trapTab}
        className="absolute inset-y-0 left-0 w-[85%] max-w-72 overscroll-contain outline-none"
        initial={{ x: '-100%' }}
        animate={{ x: 0, transition: DRAWER_SPRING }}
        exit={{ x: '-100%', transition: { ...DRAWER_SPRING, duration: 0.2 } }}
      >
        {children}
      </motion.div>
    </div>
  );
}
