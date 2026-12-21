import { useIsIllustratedTheme } from '../../lib/useActiveTheme';
import AvatarGlyph from '../ui/AvatarGlyph';
import { AVATAR_ART } from './themeArtAssets';

/** A child's avatar emoji — drawn as the matching illustrated animal under
 * the "İllüstrasiyalı" theme (filling its round container), otherwise the
 * emoji itself, exactly as before. An empty avatar («Heç biri») shows the
 * child's initials (`name`) instead, in every theme. */
export default function ThemeAvatar({ emoji, name }: { emoji: string; name?: string | null }) {
  const illustrated = useIsIllustratedTheme();
  const art = illustrated ? AVATAR_ART[emoji] : undefined;
  if (!art) return <AvatarGlyph emoji={emoji} name={name} />;
  return <img src={art} alt="" aria-hidden="true" draggable={false} className="size-full rounded-full object-cover" />;
}
