import { useState } from 'react';
import { toast } from 'sonner';
import { useAppStore, useActiveChild } from '../store/useAppStore';
import Modal from './ui/Modal';
import PinPad from './ui/PinPad';
import Select from './ui/Select';
import { avatarLabel } from './ui/initials';

/** Lets a parent switch which child the app is currently acting as — hidden
 *  entirely for a single-child family so the common case stays exactly as
 *  simple as before multi-child support existed. A parent session
 *  (authedAsParent) switches freely, same as always — they already have full
 *  oversight. A plain child session switching into a *different* child who
 *  has their own PIN set (see Child.PinHash) now has to prove it first; this
 *  is the same gap the family gate's child cards had — any sibling could
 *  freely open any other sibling's account via this dropdown with zero
 *  protection before this. */
export default function ChildSwitcher() {
  const children = useAppStore((s) => s.children);
  const setActiveChildId = useAppStore((s) => s.setActiveChildId);
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const verifyChildPinAsync = useAppStore((s) => s.verifyChildPinAsync);
  const active = useActiveChild();
  const [pinTarget, setPinTarget] = useState<string | null>(null);

  if (children.length <= 1) return null;

  const pinTargetChild = children.find((c) => c.localId === pinTarget);

  function handlePick(localId: string) {
    if (localId === active?.localId) return;

    const target = children.find((c) => c.localId === localId);
    if (!authedAsParent && target?.childId && target.hasPin) {
      setPinTarget(localId);
      return;
    }
    setActiveChildId(localId);
  }

  // Same fail-closed posture as FamilyGatePage's own PIN checks — a network
  // error never counts as "correct."
  async function handlePinComplete(value: string) {
    if (!pinTargetChild?.childId) return undefined;
    try {
      const ok = await verifyChildPinAsync(pinTargetChild.childId, value);
      if (ok) {
        setActiveChildId(pinTargetChild.localId);
        setPinTarget(null);
      } else {
        toast.error('PIN yanlışdır, yenidən cəhd edin.');
      }
      return ok;
    } catch {
      toast.error('Serverə qoşulmaq mümkün olmadı. Yenidən cəhd edin.');
      return undefined;
    }
  }

  return (
    <div>
      <Select
        value={active?.localId ?? ''}
        onChange={handlePick}
        aria-label="Aktiv uşaq"
        className="font-semibold"
        options={children.map((c) => ({ value: c.localId, label: avatarLabel(c.avatar, c.name) }))}
      />

      <Modal open={!!pinTargetChild} onClose={() => setPinTarget(null)} title={`${pinTargetChild?.name ?? ''} üçün PIN`}>
        <div className="flex flex-col items-center">
          <p className="mb-5 text-center text-body-sm text-text-500">Davam etmək üçün öz PIN-inizi daxil edin.</p>
          <PinPad length={4} dark={false} onComplete={handlePinComplete} />
        </div>
      </Modal>
    </div>
  );
}
