import { useAppStore, useActiveChild } from '../store/useAppStore';
import Select from './ui/Select';
import { avatarLabel } from './ui/initials';

/** Lets a parent pick which child's data the parent pages show (analytics,
 *  the child's messages, Social moderation…). Hidden for a single-child
 *  family. Only parent sessions render it, and a parent switches freely:
 *  every child has its own login, so there is no child PIN step here. */
export default function ChildSwitcher({ className }: { className?: string }) {
  const children = useAppStore((s) => s.children);
  const setActiveChildId = useAppStore((s) => s.setActiveChildId);
  const active = useActiveChild();

  if (children.length <= 1) return null;

  return (
    <div className={className}>
      <Select
        value={active?.localId ?? ''}
        onChange={(localId) => {
          if (localId !== active?.localId) setActiveChildId(localId);
        }}
        aria-label="Aktiv uşaq"
        className="font-semibold"
        options={children.map((c) => ({ value: c.localId, label: avatarLabel(c.avatar, c.name) }))}
      />
    </div>
  );
}
