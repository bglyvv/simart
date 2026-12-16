import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'framer-motion';
import { X } from 'lucide-react';
import { DUR, EASE_OUT } from './motion';
import { trapTab, useEscapeToClose, useFocusOnOpen, useScrollLock } from './useOverlay';

type ModalSize = 'md' | 'lg';

/** The app's one dialog. `role="dialog"`, Escape closes (the top-most one
 *  only), focus moves into the panel and back to the opener on close, Tab
 *  stays inside, and the page behind doesn't scroll. The panel never grows
 *  taller than the screen: long content scrolls inside it, on phones too. */
export default function Modal({
  open,
  onClose,
  title,
  children,
  size = 'md',
  ariaLabel,
  hideClose = false,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  /** "lg" is wider — for long forms. Both sizes scroll inside the screen. */
  size?: ModalSize;
  /** The dialog's accessible name when there's no visible `title`. */
  ariaLabel?: string;
  /** Hide the corner X (the dialog's own buttons close it instead). */
  hideClose?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useEscapeToClose(open, onClose);
  useScrollLock(open);
  useFocusOnOpen(open, panelRef);

  return (
    <AnimatePresence>
      {open && (
        <ModalLayer
          panelRef={panelRef}
          onClose={onClose}
          title={title}
          size={size}
          ariaLabel={ariaLabel}
          hideClose={hideClose}
        >
          {children}
        </ModalLayer>
      )}
    </AnimatePresence>
  );
}

function ModalLayer({
  panelRef,
  onClose,
  title,
  size,
  ariaLabel,
  hideClose,
  children,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  title?: string;
  size: ModalSize;
  ariaLabel?: string;
  hideClose: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  // While it fades out, the layer stops catching clicks, so the page is
  // usable the moment the dialog starts closing.
  const isPresent = useIsPresent();

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/60 p-4 backdrop-blur-sm"
      style={{ pointerEvents: isPresent ? 'auto' : 'none' }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { duration: DUR.pop, ease: EASE_OUT } }}
      exit={{ opacity: 0, transition: { duration: DUR.exit, ease: EASE_OUT } }}
      onClick={onClose}
    >
      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : ariaLabel}
        tabIndex={-1}
        onKeyDown={trapTab}
        className={`scrollbar-thin relative max-h-[calc(100dvh-2rem)] w-full overflow-y-auto overscroll-contain rounded-2xl bg-surface p-6 shadow-float outline-none sm:p-8 ${
          size === 'lg' ? 'max-w-3xl' : 'max-w-md'
        }`}
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0, transition: { duration: DUR.modal, ease: EASE_OUT } }}
        exit={{ opacity: 0, scale: 0.98, transition: { duration: DUR.exit, ease: EASE_OUT } }}
        onClick={(e) => e.stopPropagation()}
      >
        {!hideClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Bağla"
            className="press focus-ring absolute right-3 top-3 flex size-11 items-center justify-center rounded-full text-text-500 hover:bg-surface-alt hover:text-text-900 sm:right-4 sm:top-4"
          >
            <X size={18} />
          </button>
        )}
        {title && (
          <h3 id={titleId} className={`font-display text-h3 font-semibold text-text-900 ${hideClose ? '' : 'pr-10'}`}>
            {title}
          </h3>
        )}
        <div className={title ? 'mt-4' : ''}>{children}</div>
      </motion.div>
    </motion.div>
  );
}
