import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import landing from '../../data/landing.json';

/** Full-window player. A native modal <dialog>: the browser keeps focus inside
 * it, closes it on Escape and makes the page behind it inert. The player is
 * mounted only while the dialog is open. */
export default function VideoDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    const html = document.documentElement;
    const { overflow, paddingRight } = html.style;
    const scrollbar = window.innerWidth - html.clientWidth;
    dialog.showModal();
    html.style.overflow = 'hidden';
    if (scrollbar > 0) html.style.paddingRight = `${scrollbar}px`;
    return () => {
      html.style.overflow = overflow;
      html.style.paddingRight = paddingRight;
      dialog.close();
      opener?.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="hm-dialog"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="hm-dialog-box">
        <div className="hm-dialog-bar">
          <p>{title}</p>
          <button type="button" className="hm-dialog-close" aria-label={landing.videos.close} onClick={onClose}>
            <X size={24} aria-hidden="true" />
          </button>
        </div>
        <div className="hm-dialog-frame">{children}</div>
      </div>
    </dialog>
  );
}
