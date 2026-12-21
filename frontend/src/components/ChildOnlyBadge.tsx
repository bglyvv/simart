import { GraduationCap } from 'lucide-react';
import familyAuth from '../data/familyAuth.json';

const copy = familyAuth.examPanel.badge;

/** Stands where the «Uşaq | Valideyn» switch would be on the exam panel's
 *  login, signup and forgot-password pages, which are for child accounts
 *  only. Same height as the switch, so the form starts at the same place. */
export default function ChildOnlyBadge({ className = '' }: { className?: string }) {
  return (
    <div className={`flex min-h-[54px] items-center gap-3 rounded-full border border-border bg-surface-alt py-1 pl-1 pr-5 ${className}`}>
      <span className="flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-primary px-4 text-body font-semibold text-white shadow-soft">
        <GraduationCap size={18} aria-hidden />
        {copy.label}
      </span>
      <span className="text-body-sm text-text-500">{copy.note}</span>
    </div>
  );
}
