import { useActiveChild, useIsParentSession } from '../store/useAppStore';
import { CHILD_DEFAULT_THEME, DEFAULT_THEME, ILLUSTRATED_THEME } from './themes';

/** The theme the app is showing right now: the active child's own pick
 * (CHILD_DEFAULT_THEME until they choose one), or DEFAULT_THEME for a
 * parent session (a parent always sees the normal look — see ThemeFab's doc
 * comment). */
export function useActiveThemeId(): string {
  const isParent = useIsParentSession();
  const child = useActiveChild();
  return isParent ? DEFAULT_THEME : (child?.theme ?? CHILD_DEFAULT_THEME);
}

/** True when the "İllüstrasiyalı" theme is active — pages use it to swap in
 * the PDF mockups' real artwork (see components/illustrations/ThemeArt.tsx). */
export function useIsIllustratedTheme(): boolean {
  return useActiveThemeId() === ILLUSTRATED_THEME;
}
