import { CircleSlash, UserRound } from 'lucide-react';
import { initialsOf } from './initials';

/** A child's avatar emoji, or — when they chose «Heç biri» (an empty
 *  avatar) — their initials on a tinted disc that fills the round container
 *  around it. Theme tokens only, so it follows every theme. The initials are
 *  sized relative to the container's font size (the emoji's size). */
export default function AvatarGlyph({ emoji, name }: { emoji: string | null | undefined; name?: string | null }) {
  const value = (emoji ?? '').trim();
  if (value) return <>{value}</>;
  const initials = initialsOf(name);
  return (
    <span
      aria-hidden="true"
      className="flex size-full items-center justify-center rounded-full bg-surface-alt font-bold leading-none text-primary"
      style={{ fontSize: '0.75em' }}
    >
      {initials || <UserRound className="size-[1.2em]" strokeWidth={2.2} />}
    </span>
  );
}

/** The «Heç biri» tile's content in the avatar pickers: a crossed-out
 *  circle with a small visible label. The tile (the button) is the caller's,
 *  so it keeps that picker's shape; give it `aria-label="Heç biri"`. */
export function NoAvatarTileContent() {
  return (
    <span className="flex flex-col items-center gap-1 text-text-500">
      <CircleSlash aria-hidden="true" className="size-5" strokeWidth={2} />
      <span className="text-[10px] font-bold leading-none">Heç biri</span>
    </span>
  );
}
