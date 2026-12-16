import { useContext } from 'react';
import { Bot } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useGuideStore } from '../../store/useGuideStore';
import { GuideSlotContext } from './tourData';

/** "Bələdçi" in the family app's Topbar: replays the tour for whoever is
 *  using the app right now (the parent tour after the PIN, else the child's).
 *  Icon-only on phones, icon + label from `sm` up. */
export default function GuideButton() {
  const inFamilyApp = useContext(GuideSlotContext);
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const hasChild = useAppStore((s) => s.children.length > 0);
  const start = useGuideStore((s) => s.start);
  const running = useGuideStore((s) => s.tour !== null);

  if (!inFamilyApp || !hasChild) return null;

  return (
    <button
      type="button"
      data-tour="guide-replay"
      onClick={() => start(authedAsParent ? 'parent' : 'child')}
      disabled={running}
      aria-label="Bələdçi"
      title="Bələdçini yenidən göstər"
      className="press focus-ring flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-full border border-border bg-bg px-3 text-body-sm font-semibold text-text-700 hover:bg-border-soft sm:px-4"
    >
      <Bot size={18} aria-hidden className="shrink-0 text-primary" />
      <span className="hidden sm:inline">Bələdçi</span>
    </button>
  );
}
