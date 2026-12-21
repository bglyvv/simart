import { GraduationCap, Users } from 'lucide-react';
import ThemeAvatar from '../illustrations/ThemeAvatar';

const SIZES = { sm: 'size-8 text-base', md: 'size-11 text-xl' };

/** A student's avatar emoji (the illustrated animal under that theme), or
 *  their initials when they have none. */
export function ChildAvatar({ emoji, name, size = 'md' }: { emoji: string; name?: string | null; size?: 'sm' | 'md' }) {
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-alt ${SIZES[size]}`}>
      <ThemeAvatar emoji={emoji} name={name} />
    </span>
  );
}

export function TeacherAvatar({ size = 'md' }: { size?: 'sm' | 'md' }) {
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-primary text-white ${SIZES[size]}`}>
      <GraduationCap size={size === 'sm' ? 15 : 19} aria-hidden />
    </span>
  );
}

export function GroupAvatar({ size = 'md' }: { size?: 'sm' | 'md' }) {
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-success text-white ${SIZES[size]}`}>
      <Users size={size === 'sm' ? 15 : 19} aria-hidden />
    </span>
  );
}
