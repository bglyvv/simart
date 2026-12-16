import { create } from 'zustand';

export type GuideTourId = 'child' | 'parent';

/** The robot guide's running state (never persisted: a reload ends a tour,
 *  and whether it was already seen lives on the account, see guideService). */
export const useGuideStore = create<{
  tour: GuideTourId | null;
  /** Index into the tour's steps after `requires` filtering. */
  index: number;
  /** +1 going forward, -1 going back: a step skipped for a missing target
   *  keeps moving the same way. */
  direction: 1 | -1;
  start: (tour: GuideTourId) => void;
  goTo: (index: number, direction: 1 | -1) => void;
  stop: () => void;
}>((set) => ({
  tour: null,
  index: 0,
  direction: 1,
  start: (tour) => set({ tour, index: 0, direction: 1 }),
  goTo: (index, direction) => set({ index, direction }),
  stop: () => set({ tour: null, index: 0, direction: 1 }),
}));
