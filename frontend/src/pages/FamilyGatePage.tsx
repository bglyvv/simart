import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, Lock, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import LogoMark from '../components/LogoMark';
import PinPad from '../components/ui/PinPad';
import { DUR, EASE_OUT } from '../components/ui/motion';
import { useAppStore } from '../store/useAppStore';
import AvatarGlyph from '../components/ui/AvatarGlyph';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ui/ConfirmDialog';

export default function FamilyGatePage() {
  const navigate = useNavigate();
  const parent = useAppStore((s) => s.parent);
  const children = useAppStore((s) => s.children);
  const setActiveChildId = useAppStore((s) => s.setActiveChildId);
  const verifyPinAsync = useAppStore((s) => s.verifyPinAsync);
  const verifyChildPinAsync = useAppStore((s) => s.verifyChildPinAsync);
  const logoutParent = useAppStore((s) => s.logoutParent);
  const resetAll = useAppStore((s) => s.resetAll);
  // Signing out of the whole account from a shared device: confirmed first,
  // but no parent PIN needed (same as AddChildPage's "Çıxış").
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  // Leave first, then clear: clearing while still here would let this page's
  // own `!parent` redirect run before the navigate (same order as Settings).
  function signOut() {
    navigate('/giris', { replace: true });
    resetAll();
  }
  // Which panel is open on the right — the parent's Master PIN gate, or a
  // specific child's own PIN (see Child.PinHash). Previously this only ever
  // tracked the parent card (`gateOpen`); a child card used to enter
  // straight away with no check at all, which let any sibling open any
  // other sibling's account from this screen with zero protection.
  const [selected, setSelected] = useState<{ kind: 'parent' } | { kind: 'child'; localId: string } | null>(null);

  // Explicitly picking a child profile from this gate means the device is
  // being handed back to that child — clears a parent's still-unlocked
  // session (authedAsParent) from earlier, so a parent-only control (e.g.
  // Liqalar's redeem button) becomes visible again for them. A parent
  // switching children from the in-app ChildSwitcher while still reviewing
  // their own dashboard is a different action and must NOT clear this —
  // that goes through setActiveChildId directly, not through here.
  function enterAsChild(localId: string) {
    setActiveChildId(localId);
    logoutParent();
    navigate('/ana-sehife');
  }

  // A child with no PIN set (or no backend account at all) still enters
  // immediately, same zero-friction behavior as before this feature
  // existed — the PIN is opt-in per child, set by a parent in Settings.
  function handleChildCardClick(localId: string) {
    const child = children.find((c) => c.localId === localId);
    if (child?.childId && child.hasPin) {
      setSelected({ kind: 'child', localId });
    } else {
      enterAsChild(localId);
    }
  }

  // Backend-verified now (see useAppStore.verifyPinAsync) — a thrown error
  // (network down, Render cold-starting) is deliberately NOT treated as a
  // wrong PIN: it fails closed (never navigates) but shows a distinct
  // "couldn't reach the server" message instead of the misleading
  // "PIN yanlışdır", and returns `undefined` rather than `false` so PinPad's
  // shake animation (reserved for a genuinely wrong PIN) doesn't fire either.
  async function handlePinComplete(value: string) {
    try {
      const ok = await verifyPinAsync(value);
      if (ok) {
        toast.success('Valideyn girişi təsdiqləndi.');
        navigate('/analitika');
      } else {
        toast.error('PIN yanlışdır, yenidən cəhd edin.');
      }
      return ok;
    } catch {
      toast.error('Serverə qoşulmaq mümkün olmadı. Yenidən cəhd edin.');
      return undefined;
    }
  }

  // Same fail-closed posture as the parent's own handlePinComplete above —
  // a network error never counts as "correct."
  async function handleChildPinComplete(localId: string, childId: string, value: string) {
    try {
      const ok = await verifyChildPinAsync(childId, value);
      if (ok) {
        enterAsChild(localId);
      } else {
        toast.error('PIN yanlışdır, yenidən cəhd edin.');
      }
      return ok;
    } catch {
      toast.error('Serverə qoşulmaq mümkün olmadı. Yenidən cəhd edin.');
      return undefined;
    }
  }

  // On a phone the PIN panel opens under the member list, often below the
  // fold: bring it into view so the keypad is where the parent looks next.
  const gateRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected || !gateRef.current) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    gateRef.current.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [selected]);

  const isChildAccount = useAppStore((s) => !!s.childAccount);

  // A child account has no family gate: it is its own profile.
  if (isChildAccount) return <Navigate to="/ana-sehife" replace />;
  if (!parent) return <Navigate to="/giris" replace />;
  if (children.length === 0) return <Navigate to="/usaq-elave-et" replace />;

  const gateOpen = selected !== null;
  const selectedChild = selected?.kind === 'child' ? children.find((c) => c.localId === selected.localId) : undefined;

  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-bg px-4 py-12 sm:px-8">
      <div className="flex w-full max-w-5xl flex-col items-center">
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: EASE_OUT }}
          className="mb-10 flex flex-col items-center text-center"
        >
          <div className="mb-6 flex items-center justify-center gap-3">
            <LogoMark height={36} />
          </div>
          <h1 className="font-display text-h2 font-semibold text-text-900">Xoş gəldiniz</h1>
          <p className="mt-2 text-text-500">Davam etmək üçün profil seçin</p>
        </motion.div>

        <div className={gateOpen ? 'grid w-full gap-6 lg:grid-cols-[1fr_1.1fr]' : 'w-full max-w-xl'}>
          {/* Member list */}
          <motion.div
            initial={{ opacity: 0, x: -14 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.25, delay: 0.05, ease: EASE_OUT }}
          >
            {children.map((c) => {
              const isSelected = selected?.kind === 'child' && selected.localId === c.localId;
              return (
                <button
                  type="button"
                  key={c.localId}
                  onClick={() => handleChildCardClick(c.localId)}
                  aria-pressed={c.childId && c.hasPin ? isSelected : undefined}
                  className={`press mb-4 flex w-full items-center gap-4 rounded-md border px-6 py-5 text-left transition-colors ${
                    isSelected ? 'border-primary bg-surface-alt' : 'border-border bg-surface hover:bg-surface-alt'
                  }`}
                >
                  <div aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-full bg-primary text-2xl">
                    <AvatarGlyph emoji={c.avatar} name={c.name} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-body-lg font-bold break-words text-text-900">{c.name} (Uşaq Profili)</p>
                    <p className="mt-0.5 text-body-sm text-text-500">{c.age} yaş · Balaca Kəşfiyyatçı</p>
                  </div>
                  {c.childId && c.hasPin ? (
                    <Lock size={16} aria-label="PIN tələb olunur" className="shrink-0 text-text-400" />
                  ) : (
                    <ArrowRight size={18} aria-hidden className="shrink-0 text-text-400" />
                  )}
                </button>
              );
            })}

            {parent && (
              <button
                type="button"
                onClick={() => setSelected({ kind: 'parent' })}
                aria-pressed={selected?.kind === 'parent'}
                className={`press flex w-full items-center gap-4 rounded-md border px-6 py-5 text-left transition-colors ${
                  selected?.kind === 'parent' ? 'border-primary bg-surface-alt' : 'border-border bg-surface hover:bg-surface-alt'
                }`}
              >
                <div className="flex size-14 shrink-0 items-center justify-center rounded-full bg-surface-alt text-xl text-text-700">
                  👤
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-body-lg font-bold break-words text-text-900">{parent.name} (Valideyn)</p>
                  <p className="mt-0.5 text-body-sm text-text-500">İdarəetmə və Analitika Paneli</p>
                </div>
                <Lock size={16} aria-label="PIN tələb olunur" className="shrink-0 text-text-400" />
              </button>
            )}

            <div className="mt-6 flex justify-center">
              <Button type="button" variant="outline" size="sm" onClick={() => setConfirmSignOut(true)}>
                <LogOut size={16} aria-hidden /> Çıxış
              </Button>
            </div>
          </motion.div>

          {/* Parental gate — only once the parent profile above is selected */}
          {selected?.kind === 'parent' && (
            <motion.div
              ref={gateRef}
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: DUR.pop, ease: EASE_OUT }}
              className="rounded-md border border-border bg-surface p-6 text-center sm:p-8"
            >
              <div className="mx-auto mb-5 flex size-16 items-center justify-center rounded-full bg-primary text-2xl">
                🔒
              </div>
              <h2 className="font-display text-h4 font-semibold text-text-900">Valideyn Keçid Qapısı</h2>
              <p className="mb-6 mt-3 text-body-sm leading-relaxed text-text-500">
                {parent?.name ?? 'Valideyn'} hesabına daxil olmaq üçün Master PIN daxil edin.
              </p>

              <PinPad length={4} dark={false} onComplete={handlePinComplete} />
            </motion.div>
          )}

          {/* A child's own PIN gate — only when that child has one set (see
              Child.PinHash's doc comment) — prevents one sibling opening
              another's account from this screen. */}
          {selected?.kind === 'child' && selectedChild?.childId && (
            <motion.div
              ref={gateRef}
              key={selectedChild.localId}
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: DUR.pop, ease: EASE_OUT }}
              className="rounded-md border border-border bg-surface p-6 text-center sm:p-8"
            >
              <div className="mx-auto mb-5 flex size-16 items-center justify-center rounded-full bg-primary text-2xl">
                <AvatarGlyph emoji={selectedChild.avatar} name={selectedChild.name} />
              </div>
              <h2 className="font-display text-h4 font-semibold text-text-900">{selectedChild.name} üçün PIN</h2>
              <p className="mb-6 mt-3 text-body-sm leading-relaxed text-text-500">
                Davam etmək üçün öz PIN-inizi daxil edin.
              </p>
              <PinPad
                length={4}
                dark={false}
                onComplete={(value) => handleChildPinComplete(selectedChild.localId, selectedChild.childId!, value)}
              />
            </motion.div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmSignOut}
        onClose={() => setConfirmSignOut(false)}
        onConfirm={signOut}
        title="Hesabdan çıxılsın?"
        text="Yenidən daxil olmaq üçün e-poçtunuz və şifrəniz lazım olacaq."
        confirmLabel="Çıx"
      />
    </div>
  );
}
