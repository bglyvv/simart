import { createPortal } from 'react-dom';

/** The white page shown while `useScreenshotShield` reports `shielded`.
 *  Portaled to <body> above everything (modals, Select popups, toasts), and
 *  appears with no transition, so a snipping tool opened by a shortcut grabs
 *  only white. It is always mounted while the shield is active: print CSS
 *  (index.css, "Screenshot shield") shows it on paper even when hidden. */
export default function ScreenshotShield({ shielded, message }: { shielded: boolean; message: string }) {
  return createPortal(
    <div
      className="screenshot-shield fixed inset-0 items-center justify-center bg-white p-6 text-center"
      style={{ zIndex: 2147483647, display: shielded ? 'flex' : 'none' }}
      aria-hidden={!shielded}
    >
      <p className="max-w-xs text-body-sm" style={{ color: '#9ca3af' }}>{message}</p>
    </div>,
    document.body,
  );
}
