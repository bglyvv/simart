import type { ReactNode } from 'react';
import LogoMark from './LogoMark';
import BetaBanner from './BetaBanner';
import ThemeAvatar from './illustrations/ThemeAvatar';

/** The İmtahan paneli's layout: a full-screen page with no sidebar or app
 *  navigation, only the logo, the child taking the exam and the exam's own
 *  controls (timer, exit). */
export default function ExamPanelShell({
  childName,
  childAvatar,
  actions,
  children,
}: {
  childName?: string;
  childAvatar?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh w-full flex-col bg-bg">
      <BetaBanner />
      <header className="sticky top-0 z-20 flex min-h-[68px] flex-wrap items-center justify-between gap-3 border-b border-border bg-surface/95 px-4 py-3 backdrop-blur sm:px-8">
        <div className="flex items-center gap-4">
          <LogoMark height={28} />
          <span className="hidden rounded-full bg-surface-alt px-3 py-1 text-caption font-bold tracking-wide text-text-700 sm:inline">
            İMTAHAN PANELİ
          </span>
        </div>
        <div className="flex items-center gap-3">
          {childName && (
            <span className="flex items-center gap-2 text-body-sm font-semibold text-text-900">
              {childAvatar !== undefined && (
                <span className="flex size-8 items-center justify-center overflow-hidden rounded-full bg-surface-alt text-base">
                  <ThemeAvatar emoji={childAvatar} name={childName} />
                </span>
              )}
              {childName}
            </span>
          )}
          {actions}
        </div>
      </header>
      <main className="flex flex-1 flex-col">{children}</main>
    </div>
  );
}
