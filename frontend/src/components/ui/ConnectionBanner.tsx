import { AnimatePresence, motion } from 'framer-motion';
import { WifiOff } from 'lucide-react';

/** A fixed strip at the top of the screen while the connection is down. */
export default function ConnectionBanner({ show, message }: { show: boolean; message?: string }) {
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          role="status"
          aria-live="polite"
          initial={{ y: -48, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -48, opacity: 0 }}
          className="fixed inset-x-0 top-0 z-[60] flex items-center justify-center gap-2 bg-[#b42318] px-4 py-2.5 text-center text-body-sm font-semibold text-white shadow-float"
        >
          <WifiOff size={16} className="shrink-0" />
          <span>{message ?? 'Bağlantı kəsildi, yenidən qoşulur…'}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
