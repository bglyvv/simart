import { createContext } from 'react';
import tourData from '../../data/guideTour.json';
import type { GuideTourId } from '../../store/useGuideStore';
import type { RobotPose } from './robotPoses';

export interface GuideStep {
  id: string;
  route: string;
  /** `data-tour` value to spotlight; null = a centred step with no cut-out. */
  target: string | null;
  /** Used instead of `target` below 768px (the sidebar is hidden there). */
  mobileTarget?: string | null;
  placement?: 'top' | 'bottom' | 'left' | 'right';
  title: string;
  text: string;
  /** Named condition; the step is left out when it doesn't hold. */
  requires?: 'multiChild' | 'backend' | 'socialOpen';
  /** Leave the step out (instead of showing it centred) when its target never appears. */
  skipIfMissing?: boolean;
  /** The robot's pose. Default: `point` with a target, `explain` without. */
  pose?: RobotPose;
}

export interface GuideTourDef {
  version: number;
  steps: GuideStep[];
}

export const TOURS = tourData as Record<GuideTourId, GuideTourDef>;

export function stepPose(step: GuideStep): RobotPose {
  return step.pose ?? (step.target ? 'point' : 'explain');
}

/** Pages where each tour may start by itself. Never the public, auth, gate,
 *  admin, teacher or partner pages, and never a focus lock or a running exam. */
const CHILD_START_PAGES = new Set([
  '/ana-sehife',
  '/vərdişlər',
  '/animasiya',
  '/oyunlar',
  '/sosial',
  '/liqalar',
  '/məqsədlər',
  '/imtahanlar',
  '/mesajlar',
  '/dersler',
  '/bildirişlər',
  '/tənzimləmələr',
]);
const PARENT_START_PAGES = new Set(['/analitika', '/tənzimləmələr', '/ailə-üzvləri', '/usaq-mesajlari']);

export function decodePath(pathname: string): string {
  try {
    return decodeURI(pathname).replace(/\/+$/, '') || '/';
  } catch {
    return pathname;
  }
}

export function canAutoStart(tour: GuideTourId, path: string): boolean {
  return (tour === 'parent' ? PARENT_START_PAGES : CHILD_START_PAGES).has(path);
}

/** True inside AppShell (the family app), so Topbar knows to show "Bələdçi". */
export const GuideSlotContext = createContext(false);
