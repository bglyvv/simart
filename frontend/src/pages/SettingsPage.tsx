import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { LogOut, Trash2, KeyRound, Check, X, Wallet, Lock, Unlock, Palette, UserCog, Clock, Users, Unlink } from 'lucide-react';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar, { AvatarButton } from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Select from '../components/ui/Select';
import Input from '../components/ui/Input';
import Switch from '../components/ui/Switch';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import ErrorState from '../components/ui/ErrorState';
import { useAppStore, useActiveChild, useFamilySession, useLinkContext, type ChildProfile } from '../store/useAppStore';
import Badge from '../components/ui/Badge';
import InviteCard from '../components/InviteCard';
import SchoolField from '../components/SchoolField';
import { schoolText } from '../lib/schools';
import { useActivityStore } from '../store/useActivityStore';
import {
  fetchPendingRedemptions,
  approveRedemption,
  rejectRedemption,
  type RewardRedemption,
} from '../lib/leaguesService';
import { grantAllowance } from '../lib/walletService';
import { WALLET_ENABLED } from '../lib/features';
import ClassesCard from '../components/exam/ClassesCard';
import {
  requestProfileChange,
  fetchPendingProfileChangeRequest,
  fetchPendingProfileChangeRequests,
  approveProfileChangeRequest,
  rejectProfileChangeRequest,
  unlinkChild,
  fetchMe,
  linkErrorText,
  linkBlockedText,
  type ChildProfileChangeRequest,
} from '../lib/identityService';
import { THEME_OPTIONS, CHILD_DEFAULT_THEME } from '../lib/themes';
import familyAuthData from '../data/familyAuth.json';
import AvatarGlyph, { NoAvatarTileContent } from '../components/ui/AvatarGlyph';
import { avatarLabel } from '../components/ui/initials';

const AVATAR_OPTIONS = familyAuthData.addChild.form.avatarOptions;

export default function SettingsPage() {
  const openMenu = useOpenMobileMenu();
  const navigate = useNavigate();
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const parent = useAppStore((s) => s.parent);
  const child = useActiveChild();
  const backendChildren = useAppStore((s) => s.children).filter((c) => !!c.childId);
  const changePinAsync = useAppStore((s) => s.changePinAsync);
  const logoutParent = useAppStore((s) => s.logoutParent);
  const resetAll = useAppStore((s) => s.resetAll);

  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [changingPin, setChangingPin] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  // Backend-verified now (useAppStore.changePinAsync) — the current PIN is
  // always re-checked (server-side for a backend-synced family, locally
  // otherwise) before anything changes; the current value is never shown
  // anywhere in this UI, only ever typed in to prove it's known.
  async function savePin() {
    if (!/^\d{4}$/.test(currentPin)) {
      toast.error('Cari PIN 4 rəqəmdən ibarət olmalıdır.');
      return;
    }
    if (!/^\d{4}$/.test(newPin)) {
      toast.error('Yeni PIN 4 rəqəmdən ibarət olmalıdır.');
      return;
    }
    if (newPin !== confirmPin) {
      toast.error('Yeni PIN təsdiqi uyğun gəlmir.');
      return;
    }
    setChangingPin(true);
    try {
      await changePinAsync(currentPin, newPin);
      toast.success('PIN yeniləndi.');
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      toast.error(
        message.includes('Incorrect current PIN')
          ? 'Cari PIN yanlışdır.'
          : message.includes('4 digits')
            ? 'Yeni PIN 4 rəqəmdən ibarət olmalıdır.'
            : 'PIN yenilənə bilmədi.',
      );
    } finally {
      setChangingPin(false);
    }
  }

  function handleLogout() {
    logoutParent();
    navigate('/aile-qapisi');
  }

  function handleReset() {
    setConfirmReset(false);
    resetAll();
    navigate('/qeydiyyat');
  }

  return (
    <AppShell>
      <Topbar title="Tənzimləmələr" subtitle="Hesab və təhlükəsizlik" onMenuClick={openMenu} actions={<AvatarButton />} />

      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto flex max-w-2xl flex-col gap-10">
          {authedAsParent ? (
            <>
              <SettingsSection title="Hesab">
                <Card padding="lg">
                  <CardTitle>Ailə Profili</CardTitle>
                  <div className="mt-4 flex flex-col gap-3 text-body-sm">
                    <Row label="Valideyn" value={parent?.name ?? '—'} />
                    <Row label="Əlaqə" value={parent?.email ?? '—'} />
                    <Row label="Şəhər" value={child?.city ?? '—'} />
                    <Row label="Məktəb" value={schoolText(child?.school)} />
                  </div>
                </Card>
              </SettingsSection>

              {(backendChildren.length > 0 || !!parent?.token) && (
                <SettingsSection title="Uşaqlar">
                  {parent?.familyId && parent.token && (
                    <div data-tour="settings-family">
                      <FamilyMembersCard familyId={parent.familyId} token={parent.token} />
                    </div>
                  )}

                  {parent?.familyId && <ProfileChangeRequestsCard familyId={parent.familyId} token={parent.token} />}

                  {parent?.familyId && <RewardApprovalsCard familyId={parent.familyId} token={parent.token} />}

                  {WALLET_ENABLED && parent?.familyId && backendChildren.length > 0 && (
                    <AllowanceCard childOptions={backendChildren} token={parent.token} />
                  )}

                  {parent?.familyId && backendChildren.length > 0 && (
                    <ClassesCard childOptions={backendChildren} token={parent.token} />
                  )}

                  {backendChildren.length > 0 && (
                    <div data-tour="settings-child-pins">
                      <ChildPinsCard childOptions={backendChildren} />
                    </div>
                  )}
                </SettingsSection>
              )}

              <SettingsSection title="Təhlükəsizlik">
                <Card padding="lg" data-tour="settings-master-pin">
                  <CardTitle>Master PIN</CardTitle>
                  <p className="mb-4 mt-1 text-body-sm text-text-500">
                    Valideyn Keçid Qapısı üçün PIN-i dəyişin. Dəyişiklik üçün cari PIN-i bilmək tələb olunur.
                  </p>
                  <div className="flex flex-col gap-3">
                    <PinInput value={currentPin} onChange={setCurrentPin} placeholder="Cari PIN" autoComplete="off" />
                    <PinInput value={newPin} onChange={setNewPin} placeholder="Yeni PIN" />
                    <PinInput value={confirmPin} onChange={setConfirmPin} placeholder="Yeni PIN-i təsdiqlə" />
                    <Button variant="primary" size="sm" onClick={savePin} loading={changingPin}>
                      <KeyRound size={15} /> Yadda Saxla
                    </Button>
                  </div>
                </Card>

                <Card padding="lg" className="flex flex-col gap-3">
                  <CardTitle>Çıxış və sıfırlama</CardTitle>
                  <Button variant="outline" full onClick={handleLogout}>
                    <LogOut size={16} /> Valideyn Panelindən Çıx
                  </Button>
                  <Button variant="danger" full onClick={() => setConfirmReset(true)}>
                    <Trash2 size={16} /> Bütün Məlumatları Sıfırla
                  </Button>
                </Card>
              </SettingsSection>

              <ConfirmDialog
                open={confirmReset}
                onClose={() => setConfirmReset(false)}
                onConfirm={handleReset}
                tone="danger"
                title="Bütün məlumatlar sıfırlansın?"
                text="Bütün ailə məlumatını və tərəqqini silmək istədiyinizə əminsiniz? Bu əməliyyat bu cihazdakı məlumatları silir və geri qaytarıla bilməz."
                confirmLabel="Sıfırla"
              />
            </>
          ) : (
            <ChildSettingsView />
          )}
        </div>
      </main>
    </AppShell>
  );
}

/** A group of related cards under one small heading ("Hesab", "Uşaqlar",
 *  "Təhlükəsizlik"): gap-6 between its cards, gap-10 between groups. */
function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-6" aria-label={title}>
      <h2 className="-mb-2 px-1 font-display text-body-lg font-semibold text-text-500">{title}</h2>
      {children}
    </section>
  );
}

/** One heading style for every settings card. */
function CardTitle({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <h3 className="flex items-center gap-2 font-display text-h4 font-semibold text-text-900">
      {icon}
      {children}
    </h3>
  );
}

/** A 4-digit PIN field: digits only, numeric keypad, no autofill of an old
 *  PIN (`new-password` for a PIN being set, `off` for the current one). */
function PinInput({
  value,
  onChange,
  placeholder,
  size = 'md',
  autoComplete = 'new-password',
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  size?: 'sm' | 'md';
  autoComplete?: string;
}) {
  return (
    <Input
      variant="bold"
      size={size}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
      type="password"
      inputMode="numeric"
      pattern="[0-9]*"
      autoComplete={autoComplete}
      placeholder={placeholder}
      aria-label={placeholder}
    />
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border-soft pb-2.5 last:border-0">
      <span className="shrink-0 text-text-500">{label}</span>
      <span className="min-w-0 break-words text-right font-semibold text-text-900 [overflow-wrap:anywhere]">{value}</span>
    </div>
  );
}

/** Parent-only: the other half of the real "Mükafat Mağazası" (reward store)
 * flow — a child's redeem request on LeaguesPage.tsx debits their XP
 * immediately and lands here as "pending" until a parent approves it (no
 * further change) or rejects it (the XP is refunded). Matches the reward
 * store's own disclaimer text about codes only unlocking after approval. */
function RewardApprovalsCard({ familyId, token }: { familyId: string; token: string }) {
  const addActivity = useActivityStore((s) => s.addEntry);
  const [pending, setPending] = useState<RewardRedemption[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  function load() {
    setLoadError(false);
    fetchPendingRedemptions(familyId, token)
      .then(setPending)
      .catch((err) => {
        console.error('Mükafat sorğuları yüklənmədi:', err);
        setLoadError(true);
      });
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [familyId]);

  async function resolve(redemptionId: string, approve: boolean) {
    setResolvingId(redemptionId);
    try {
      await (approve ? approveRedemption : rejectRedemption)(redemptionId, token);
      toast.success(approve ? 'Mükafat təsdiqləndi.' : 'Mükafat ləğv edildi, XP geri qaytarıldı.');
      const row = pending?.find((r) => r.id === redemptionId);
      addActivity({
        type: approve ? 'reward_approved' : 'reward_rejected',
        text: row
          ? `"${row.rewardTitle}" mükafatı (${row.childName}) ${approve ? 'təsdiqləndi' : 'ləğv edildi'}`
          : approve
            ? 'Mükafat sorğusu təsdiqləndi'
            : 'Mükafat sorğusu ləğv edildi',
      });
      setPending((rows) => rows?.filter((r) => r.id !== redemptionId) ?? rows);
    } catch (err) {
      // Same reasoning as LoginPage/LeaguesPage: the backend's error text is
      // English by design, this UI isn't.
      const message = err instanceof Error ? err.message : '';
      toast.error(
        message.includes('already been resolved')
          ? 'Bu sorğu artıq həll edilib.'
          : 'Əməliyyat uğursuz oldu.',
      );
    } finally {
      setResolvingId(null);
    }
  }

  if (pending !== null && pending.length === 0 && !loadError) return null;

  return (
    <Card padding="lg">
      <CardTitle>Mükafat Təsdiqləri</CardTitle>
      <p className="mb-4 mt-1 text-body-sm text-text-500">
        Uşağınızın mükafat mağazasından etdiyi sorğular — təsdiqlədikdə xal geri qaytarılmır, ləğv etdikdə xal geri qaytarılır.
      </p>

      {loadError && <ErrorState inline message="Sorğular yüklənmədi." onRetry={load} className="mb-3" />}

      {(pending ?? []).length > 0 && (
        <div className="flex flex-col gap-2">
          {(pending ?? []).map((r) => (
            <div key={r.id} className="flex items-center gap-3 rounded-xl bg-surface-alt px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm font-bold text-text-900">{r.rewardTitle}</p>
                <p className="truncate text-caption text-text-500">{r.childName} · {r.costXp} XP</p>
              </div>
              <Button
                size="sm"
                variant="success"
                disabled={resolvingId === r.id}
                onClick={() => resolve(r.id, true)}
                aria-label="Təsdiqlə"
                title="Təsdiqlə"
              >
                <Check size={14} />
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={resolvingId === r.id}
                onClick={() => resolve(r.id, false)}
                aria-label="Ləğv et"
                title="Ləğv et"
              >
                <X size={14} />
              </Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/** Parent-only: the real version of "Valideyn Cib Pulu" — WalletPage.tsx's
 * "💰 Valideyn Şərti Cib Pulu" card only ever showed a progress bar toward
 * the Diamond league, with nothing anywhere that actually credited the
 * wallet. This is a direct, manual grant — a parent decides the amount and
 * sends it, same trust level as CustomHabitsCard above (a parent acting on
 * their own family, not an admin-gated action). Deliberately NOT built:
 * automatic AZN credits tied to a league-tier change or a weekly streak —
 * see GrantAllowanceCommand's doc comment in the backend for why. */
function AllowanceCard({ childOptions, token }: { childOptions: ChildProfile[]; token: string }) {
  const addActivity = useActivityStore((s) => s.addEntry);
  const activeChild = useActiveChild();
  // Defaults to whichever child is currently active in the switcher, but a
  // multi-child family can send allowance to any of their backend-synced
  // children from here, independent of which one is active.
  const [selectedLocalId, setSelectedLocalId] = useState(
    () => (activeChild && childOptions.some((c) => c.localId === activeChild.localId) ? activeChild.localId : childOptions[0].localId),
  );
  const [amount, setAmount] = useState('5');
  const [submitting, setSubmitting] = useState(false);

  const selectedChild = childOptions.find((c) => c.localId === selectedLocalId) ?? childOptions[0];

  async function handleGrant(e: FormEvent) {
    e.preventDefault();
    const amountAzn = Number(amount);
    if (!Number.isFinite(amountAzn) || amountAzn <= 0) {
      toast.error('Düzgün məbləğ daxil edin.');
      return;
    }
    if (!selectedChild.childId) return;
    setSubmitting(true);
    try {
      await grantAllowance(selectedChild.childId, amountAzn, token);
      toast.success(`${amountAzn.toFixed(2)} AZN cib pulu cüzdana əlavə edildi.`);
      addActivity({
        type: 'allowance_granted',
        text: `${selectedChild.name} üçün ${amountAzn.toFixed(2)} AZN cib pulu göndərildi`,
      });
      setAmount('5');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Cib pulu əlavə edilə bilmədi.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card padding="lg">
      <CardTitle>Cib Pulu Göndər</CardTitle>
      <p className="mb-4 mt-1 text-body-sm text-text-500">
        Uşağınızın real cüzdan balansına birbaşa cib pulu yükləyin.
      </p>
      <form onSubmit={handleGrant} className="flex flex-col gap-3">
        {childOptions.length > 1 && (
          <label>
            <span className="mb-1.5 block text-caption font-bold text-text-700">UŞAQ</span>
            <Select variant="bold"
              value={selectedLocalId}
              onChange={setSelectedLocalId}
              options={childOptions.map((c) => ({ value: c.localId, label: avatarLabel(c.avatar, c.name) }))}
            />
          </label>
        )}
        <div className="flex gap-3">
          <Input
            variant="bold"
            fullWidth={false}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            type="number"
            inputMode="decimal"
            min={0.01}
            max={500}
            step="0.01"
            aria-label="Məbləğ (AZN)"
            className="w-32 tabular-nums"
          />
          <Button type="submit" variant="primary" loading={submitting}>
            <Wallet size={15} /> AZN Göndər
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Parent-only, "Uşaqlar": who is in the family — the children (with a
 *  badge for those with their own login, and an unlink button for them only)
 *  and the parents (at most two) — plus the parent's own invite code and a
 *  field for a child's code. A second parent joins with a child's code. */
function FamilyMembersCard({ familyId, token }: { familyId: string; token: string }) {
  const kids = useAppStore((s) => s.children);
  const parents = useAppStore((s) => s.familyParents);
  const selfId = useAppStore((s) => s.parent?.parentId);
  const applyMe = useAppStore((s) => s.applyMe);
  const [unlinkTarget, setUnlinkTarget] = useState<ChildProfile | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const backendKids = kids.filter((k) => !!k.childId);

  async function confirmUnlink() {
    if (!unlinkTarget?.childId) return;
    setUnlinking(true);
    try {
      const me = await unlinkChild(familyId, unlinkTarget.childId, token);
      applyMe(me);
      toast.success(`${unlinkTarget.name} ailədən ayrıldı.`);
      setUnlinkTarget(null);
    } catch (err) {
      toast.error(linkErrorText(err));
    } finally {
      setUnlinking(false);
    }
  }

  return (
    <Card padding="lg">
      <CardTitle icon={<Users size={18} aria-hidden />}>Ailə üzvləri</CardTitle>
      <p className="mb-4 mt-1 text-body-sm text-text-500">
        Uşaqlar öz hesablarını özləri yaradır və kodla ailəyə qoşulur. İkinci valideyn uşağın kodu ilə qoşula bilər.
      </p>

      <div className="flex flex-col gap-2">
        {backendKids.length === 0 && (
          <p className="rounded-xl bg-surface-alt px-4 py-3 text-body-sm text-text-500">Hələ bağlı uşaq yoxdur.</p>
        )}
        {backendKids.map((c) => (
          <div key={c.localId} className="flex flex-wrap items-center gap-3 rounded-xl bg-surface-alt px-4 py-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-base"><AvatarGlyph emoji={c.avatar} name={c.name} /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-body-sm font-bold text-text-900">{c.name}</p>
              <Badge tone={c.hasLogin ? 'green' : 'purple'} className="mt-1">
                {c.hasLogin ? 'Öz hesabı var' : 'Hesabsız profil'}
              </Badge>
            </div>
            {c.hasLogin && (
              <Button size="sm" variant="outline" onClick={() => setUnlinkTarget(c)}>
                <Unlink size={14} aria-hidden /> Ayır
              </Button>
            )}
          </div>
        ))}

        {parents.map((p) => (
          <div key={p.parentId} className="flex items-center gap-3 rounded-xl bg-surface-alt px-4 py-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-base" aria-hidden>
              👤
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-body-sm font-bold text-text-900">{p.fullName}</p>
              <p className="text-caption text-text-500">Valideyn{p.parentId === selfId ? ' · Siz' : ''}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-6 border-t border-border-soft pt-6">
        <h4 className="mb-4 font-display text-body-lg font-semibold text-text-900">Uşaq əlavə et</h4>
        <InviteCard token={token} kind="parent" />
      </div>

      <ConfirmDialog
        open={!!unlinkTarget}
        onClose={() => setUnlinkTarget(null)}
        onConfirm={confirmUnlink}
        loading={unlinking}
        tone="danger"
        title={unlinkTarget ? `${unlinkTarget.name} ailədən ayrılsın?` : ''}
        text="Uşaq öz hesabında qalır və bütün tərəqqisi saxlanılır, amma bu ailədən çıxır və Sosial bölmə onun üçün bağlanır. Yenidən kodla bağlamaq olar."
        confirmLabel="Ayır"
      />
    </Card>
  );
}

/** Parent-only: lets a parent set (or clear) each of their backend-synced
 * children's own, optional PIN (see Child.PinHash's doc comment in the
 * backend) — gates one sibling opening another's account from the family
 * gate or the sidebar ChildSwitcher. Never shows the PIN itself once set,
 * same "write-only, never read back" posture the Master PIN card already
 * has above. */
function ChildPinsCard({ childOptions }: { childOptions: ChildProfile[] }) {
  const setChildPinAsync = useAppStore((s) => s.setChildPinAsync);
  const [editingLocalId, setEditingLocalId] = useState<string | null>(null);
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busyLocalId, setBusyLocalId] = useState<string | null>(null);

  function startEditing(localId: string) {
    setEditingLocalId(localId);
    setNewPin('');
    setConfirmPin('');
  }

  async function save(child: ChildProfile) {
    if (!/^\d{4}$/.test(newPin)) {
      toast.error('PIN 4 rəqəmdən ibarət olmalıdır.');
      return;
    }
    if (newPin !== confirmPin) {
      toast.error('PIN təsdiqi uyğun gəlmir.');
      return;
    }
    if (!child.childId) return;
    setBusyLocalId(child.localId);
    try {
      await setChildPinAsync(child.childId, newPin);
      toast.success(`${child.name} üçün PIN quruldu.`);
      setEditingLocalId(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'PIN quraşdırıla bilmədi.');
    } finally {
      setBusyLocalId(null);
    }
  }

  async function clear(child: ChildProfile) {
    if (!child.childId) return;
    setBusyLocalId(child.localId);
    try {
      await setChildPinAsync(child.childId, null);
      toast.success(`${child.name} üçün PIN silindi.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'PIN silinə bilmədi.');
    } finally {
      setBusyLocalId(null);
    }
  }

  return (
    <Card padding="lg">
      <CardTitle>Uşaq PIN-ləri</CardTitle>
      <p className="mb-4 mt-1 text-body-sm text-text-500">
        Hər uşağa öz PIN-ini təyin edin — qardaş-bacılar bir-birinin profilinə PIN olmadan keçə bilməyəcək.
      </p>
      <div className="flex flex-col gap-2">
        {childOptions.map((c) => (
          <div key={c.localId} className="rounded-xl bg-surface-alt px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-base">
                <AvatarGlyph emoji={c.avatar} name={c.name} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm font-bold text-text-900">{c.name}</p>
                <p className="flex items-center gap-1 text-caption text-text-500">
                  {c.hasPin ? <><Lock size={12} aria-hidden /> PIN qoyulub</> : <><Unlock size={12} aria-hidden /> PIN yoxdur</>}
                </p>
              </div>
              {editingLocalId !== c.localId && (
                <div className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyLocalId === c.localId}
                    onClick={() => startEditing(c.localId)}
                  >
                    {c.hasPin ? 'Dəyiş' : 'Təyin et'}
                  </Button>
                  {c.hasPin && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyLocalId === c.localId}
                      onClick={() => clear(c)}
                    >
                      Sil
                    </Button>
                  )}
                </div>
              )}
            </div>

            {editingLocalId === c.localId && (
              <div className="mt-3 flex flex-col gap-2">
                <PinInput size="sm" value={newPin} onChange={setNewPin} placeholder="Yeni PIN" />
                <PinInput size="sm" value={confirmPin} onChange={setConfirmPin} placeholder="Yeni PIN-i təsdiqlə" />
                <div className="flex gap-2">
                  <Button size="sm" variant="success" loading={busyLocalId === c.localId} onClick={() => save(c)}>
                    Yadda Saxla
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditingLocalId(null)}>
                    Ləğv et
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Parent-only: the review queue for a child's own "I want a different
 * name/avatar" request (see ChildSettingsView's ProfileEditSection below) —
 * same approve/reject shape RewardApprovalsCard already uses for reward
 * redemptions. Approving applies the new name/avatar server-side; rejecting
 * leaves the child's profile untouched. Either way the request leaves this
 * queue — there's no "undo" once resolved. */
function ProfileChangeRequestsCard({ familyId, token }: { familyId: string; token: string }) {
  const applyMe = useAppStore((s) => s.applyMe);
  const [pending, setPending] = useState<ChildProfileChangeRequest[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  function load() {
    setLoadError(false);
    fetchPendingProfileChangeRequests(familyId, token)
      .then(setPending)
      .catch((err) => {
        console.error('Profil sorğuları yüklənmədi:', err);
        setLoadError(true);
      });
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [familyId]);

  async function resolve(requestId: string, approve: boolean) {
    setResolvingId(requestId);
    try {
      await (approve ? approveProfileChangeRequest : rejectProfileChangeRequest)(requestId, token);
      toast.success(approve ? 'Profil dəyişikliyi təsdiqləndi.' : 'Profil dəyişikliyi ləğv edildi.');
      setPending((rows) => rows?.filter((r) => r.id !== requestId) ?? rows);
      // An approval changed the child's name/avatar/school: pull them in.
      if (approve)
        fetchMe(token)
          .then(applyMe)
          .catch(() => {});
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      toast.error(
        message.includes('already been resolved')
          ? 'Bu sorğu artıq həll edilib.'
          : 'Əməliyyat uğursuz oldu.',
      );
    } finally {
      setResolvingId(null);
    }
  }

  if (pending !== null && pending.length === 0 && !loadError) return null;

  return (
    <Card padding="lg">
      <CardTitle>Profil Dəyişiklik Sorğuları</CardTitle>
      <p className="mb-4 mt-1 text-body-sm text-text-500">
        Uşağınızın təklif etdiyi ad, avatar və məktəb dəyişiklikləri — təsdiqlədikdə profilə tətbiq olunur.
      </p>

      {loadError && <ErrorState inline message="Sorğular yüklənmədi." onRetry={load} className="mb-3" />}

      {(pending ?? []).length > 0 && (
        <div className="flex flex-col gap-2">
          {(pending ?? []).map((r) => (
            <div key={r.id} className="flex flex-wrap items-start gap-3 rounded-xl bg-surface-alt px-4 py-3 sm:flex-nowrap sm:items-center">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-base">
                <AvatarGlyph emoji={r.newAvatarEmoji} name={r.newName} />
              </span>
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <p className="text-body-sm font-bold text-text-900">
                  {r.currentName} → {r.newName}
                </p>
                <p className="text-caption text-text-500">Yeni avatar: {r.newAvatarEmoji || 'Heç biri'}</p>
                {r.changesSchool && (
                  <p className="text-caption text-text-500">
                    Məktəb: {schoolText(r.currentSchool)} → {r.newSchool?.trim() ? r.newSchool : 'silinir'}
                  </p>
                )}
              </div>
              {/* On a phone the buttons drop below the text so it gets the full width. */}
              <div className="flex w-full shrink-0 justify-end gap-2 sm:w-auto">
                <Button
                  size="sm"
                  variant="success"
                  disabled={resolvingId === r.id}
                  onClick={() => resolve(r.id, true)}
                  aria-label="Təsdiqlə"
                  title="Təsdiqlə"
                >
                  <Check size={14} />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={resolvingId === r.id}
                  onClick={() => resolve(r.id, false)}
                  aria-label="Ləğv et"
                  title="Ləğv et"
                >
                  <X size={14} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/** Child-only settings view — everything here is scoped to whichever child
 * is currently active (there's no separate "which child is editing"
 * concept; the active child IS the one using the device right now, same
 * assumption every other child-facing page already makes). */
function ChildSettingsView() {
  const navigate = useNavigate();
  const child = useActiveChild();
  const session = useFamilySession();
  const childAccount = useAppStore((s) => s.childAccount);
  const resetAll = useAppStore((s) => s.resetAll);
  const [confirmLogout, setConfirmLogout] = useState(false);

  // A child account signs out of this device; a child profile in a parent's
  // session goes back to the family gate (the parent stays signed in).
  function handleLogout() {
    if (childAccount) {
      // Leave first: clearing the session while still here would let the
      // route guard redirect to plain /giris before this navigate runs.
      navigate('/giris?kind=child', { replace: true });
      resetAll();
    } else {
      navigate('/aile-qapisi');
    }
  }

  if (!child) return null;

  return (
    <div className="flex flex-col gap-6">
      {childAccount && <MyParentsCard />}

      {child.childId && session?.token && (
        <ProfileEditSection
          childId={child.childId}
          name={child.name}
          avatar={child.avatar}
          city={child.city}
          school={child.school ?? ''}
          token={session.token}
          appliesAtOnce={!!childAccount && !childAccount.linked}
        />
      )}

      {child.childId && (
        <ChildOwnPinSection childId={child.childId} hasPin={!!child.hasPin} needsCurrent={!!childAccount && !!child.hasPin} />
      )}

      <ThemeSection />

      <Card padding="lg" className="flex flex-col gap-3">
        <CardTitle>Hesab</CardTitle>
        {childAccount && <Row label="E-poçt" value={childAccount.email} />}
        <Button variant="outline" full onClick={() => (childAccount ? setConfirmLogout(true) : handleLogout())}>
          <LogOut size={16} /> {childAccount ? 'Hesabdan çıx' : 'Çıxış'}
        </Button>
      </Card>

      <ConfirmDialog
        open={confirmLogout}
        onClose={() => setConfirmLogout(false)}
        onConfirm={handleLogout}
        title="Hesabdan çıxılsın?"
        text="Yenidən daxil olmaq üçün e-poçtun və şifrən lazım olacaq."
        confirmLabel="Çıx"
      />
    </div>
  );
}

/** A child account's "Valideynlərim": the parents linked to it (if any) and
 *  its own code/link/QR — a second parent can still join with it. */
function MyParentsCard() {
  const childAccount = useAppStore((s) => s.childAccount);
  const linkCtx = useLinkContext();
  if (!childAccount) return null;
  const { parents, token, linked } = childAccount;
  // The same rule the link confirm uses: entering a parent's code is only
  // offered while unlinked, and sharing the own code until the family is full.
  const parentCount = linkCtx.viewer === 'child' ? linkCtx.parentCount : 0;
  const full = !!linkBlockedText(linkCtx);
  return (
    <Card padding="lg" data-tour="settings-my-parents">
      <CardTitle icon={<Users size={18} aria-hidden />}>Valideynlərim</CardTitle>
      {linked ? (
        <div className="mt-4 flex flex-col gap-2">
          {parents.map((p) => (
            <div key={p.parentId} className="flex items-center gap-3 rounded-xl bg-surface-alt px-4 py-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-base" aria-hidden>
                👤
              </span>
              <p className="min-w-0 flex-1 truncate text-body-sm font-bold text-text-900">{p.fullName}</p>
            </div>
          ))}
          {!full && (
            <p className="mt-2 text-body-sm text-text-500">İkinci valideynin də qoşula bilər: kodunu ona göndər.</p>
          )}
        </div>
      ) : (
        <p className="mt-1 text-body-sm text-text-500">
          Hələ valideyn bağlanmayıb. Sosial bölməni açmaq üçün kodunu valideyninə göndər, ya da onun kodunu daxil et.
        </p>
      )}
      {!full && (
        <div className="mt-6 border-t border-border-soft pt-6">
          <InviteCard token={token} kind="child" showEnterCode={parentCount === 0} />
        </div>
      )}
    </Card>
  );
}

/** A child proposing their own new name/avatar — held pending until a
 * parent approves/rejects it from ProfileChangeRequestsCard above. The
 * backend has no way to report *why* a request left the pending queue (only
 * "still pending" or not), so once it's no longer pending this just quietly
 * returns to the edit form rather than guessing approved/rejected. */
function ProfileEditSection({
  childId,
  name,
  avatar,
  city,
  school,
  token,
  appliesAtOnce = false,
}: {
  childId: string;
  name: string;
  avatar: string;
  city: string;
  /** The current school ('' for none). */
  school: string;
  token: string;
  /** A child account with no parent: the backend applies the change at once. */
  appliesAtOnce?: boolean;
}) {
  const applyMe = useAppStore((s) => s.applyMe);
  const [pending, setPending] = useState<ChildProfileChangeRequest | null | undefined>(undefined);
  const [draftName, setDraftName] = useState(name);
  const [draftAvatar, setDraftAvatar] = useState(avatar);
  const [draftSchool, setDraftSchool] = useState(school);
  const [submitting, setSubmitting] = useState(false);
  // The drafts follow the saved profile (e.g. `/me` arriving after a reload,
  // or a parent's approval) until the child edits them. Adjusted during
  // render, React's pattern for state derived from changing props.
  const [dirty, setDirty] = useState(false);
  const [synced, setSynced] = useState({ name, avatar, school });
  if (!dirty && (synced.name !== name || synced.avatar !== avatar || synced.school !== school)) {
    setSynced({ name, avatar, school });
    setDraftName(name);
    setDraftAvatar(avatar);
    setDraftSchool(school);
  }
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      setDirty(true);
      set(v);
    };

  useEffect(() => {
    fetchPendingProfileChangeRequest(childId, token)
      .then(setPending)
      .catch(() => setPending(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!draftName.trim()) {
      toast.error('Ad boş ola bilməz.');
      return;
    }
    const nextSchool = draftSchool.trim();
    // Only send the school when it changes: a missing key leaves it alone.
    const schoolChange = nextSchool !== school.trim() ? nextSchool || null : undefined;
    setSubmitting(true);
    try {
      const result = await requestProfileChange(childId, draftName.trim(), draftAvatar, token, schoolChange);
      // Saved: the drafts follow the profile again.
      setDirty(false);
      if (result.status === 'approved') {
        // No parent to approve it: already applied. Pull the new name/avatar.
        setPending(null);
        toast.success('Profil yeniləndi.');
        fetchMe(token)
          .then(applyMe)
          .catch(() => {});
      } else {
        setPending(result);
        // Until the parent decides, the form shows the saved profile again.
        setDraftName(name);
        setDraftAvatar(avatar);
        setDraftSchool(school);
        toast.success('Sorğu göndərildi — valideyninin təsdiqini gözləyir.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      // The 409 is English ("… is already pending for this child."); the
      // 400s (e.g. «Ad tələb olunur.», the school's 200-character
      // limit) are already Azerbaijani.
      toast.error(
        /already (has a )?pending|already pending/i.test(message)
          ? 'Artıq gözləyən bir sorğun var.'
          : /[əğıöüşçİ]/i.test(message)
            ? message
            : 'Sorğu göndərilə bilmədi.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card padding="lg">
      <CardTitle icon={<UserCog size={18} aria-hidden />}>Profilim</CardTitle>
      <p className="mb-4 mt-1 text-body-sm text-text-500">
        {appliesAtOnce
          ? 'Dəyişiklik dərhal tətbiq olunur.'
          : 'Dəyişiklik birbaşa tətbiq olunmur — valideyninin təsdiqini gözləyir.'}
      </p>

      <div className="mb-4 flex flex-col gap-3 text-body-sm">
        <Row label="Şəhər" value={city || '—'} />
        {pending && <Row label="Məktəb" value={schoolText(school)} />}
      </div>

      {pending === undefined ? null : pending ? (
        <div className="flex items-center gap-3 rounded-xl bg-surface-alt px-4 py-3">
          <Clock size={18} aria-hidden className="shrink-0 text-text-500" />
          <p className="text-body-sm text-text-700">
            <span className="font-bold">{pending.newName}</span> (avatar: {pending.newAvatarEmoji || 'Heç biri'})
            {pending.changesSchool && (
              <>
                , məktəb: <span className="font-bold">{pending.newSchool?.trim() ? pending.newSchool : 'seçilməyib'}</span>
              </>
            )}{' '}
            — valideyn təsdiqini gözləyir.
          </p>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Input
            variant="bold"
            value={draftName}
            onChange={(e) => edit(setDraftName)(e.target.value)}
            placeholder="Ad"
            aria-label="Ad"
            autoComplete="off"
          />
          <div className="grid grid-cols-5 gap-2 sm:grid-cols-7" role="group" aria-label="Avatar">
            <button
              type="button"
              onClick={() => edit(setDraftAvatar)('')}
              aria-pressed={draftAvatar === ''}
              aria-label="Heç biri"
              title="Avatarsız — adının baş hərfləri göstərilir"
              className={`press-deep flex aspect-square items-center justify-center rounded-xl border-2 transition-colors ${
                draftAvatar === '' ? 'border-primary bg-surface-alt' : 'border-transparent bg-surface-alt hover:bg-border-soft'
              }`}
            >
              <NoAvatarTileContent />
            </button>
            {AVATAR_OPTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => edit(setDraftAvatar)(emoji)}
                aria-pressed={draftAvatar === emoji}
                className={`press-deep flex aspect-square items-center justify-center rounded-xl border-2 text-xl transition-colors ${
                  draftAvatar === emoji ? 'border-primary bg-surface-alt' : 'border-transparent bg-surface-alt hover:bg-border-soft'
                }`}
              >
                {emoji}
              </button>
            ))}
          </div>
          <SchoolField value={draftSchool} onChange={edit(setDraftSchool)} variant="bold" />
          <Button type="submit" variant="primary" size="sm" loading={submitting}>
            {appliesAtOnce ? 'Yadda Saxla' : 'Təsdiq üçün Göndər'}
          </Button>
        </form>
      )}
    </Card>
  );
}

/** A child changing their own PIN directly — no parent approval, and no
 * "current PIN" step either (SetChildPinCommand doesn't ask for one; the
 * bearer token this session already holds is proof enough it's a
 * legitimate member of the family). Mirrors ChildPinsCard's form, just
 * self-service instead of parent-administered. */
function ChildOwnPinSection({ childId, hasPin, needsCurrent = false }: { childId: string; hasPin: boolean; needsCurrent?: boolean }) {
  const setChildPinAsync = useAppStore((s) => s.setChildPinAsync);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [saving, setSaving] = useState(false);
  // A child account with no parent linked is alone in its family: no
  // siblings to keep out, so the hint doesn't mention them.
  const alone = useAppStore((s) => !!s.childAccount && !s.childAccount.linked);

  async function save() {
    if (!/^\d{4}$/.test(newPin)) {
      toast.error('PIN 4 rəqəmdən ibarət olmalıdır.');
      return;
    }
    if (newPin !== confirmPin) {
      toast.error('PIN təsdiqi uyğun gəlmir.');
      return;
    }
    if (needsCurrent && !/^\d{4}$/.test(currentPin)) {
      toast.error('Hazırkı PIN-i daxil et.');
      return;
    }
    setSaving(true);
    try {
      await setChildPinAsync(childId, newPin, needsCurrent ? currentPin : undefined);
      toast.success('PIN yeniləndi.');
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'PIN yenilənə bilmədi.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card padding="lg">
      <CardTitle icon={<KeyRound size={18} aria-hidden />}>Mənim PIN-im</CardTitle>
      <p className="mb-4 mt-1 text-body-sm text-text-500">
        {alone
          ? hasPin
            ? 'Profilini başqalarından qorumaq üçün PIN-i dəyiş.'
            : 'Profilini başqalarından qorumaq üçün PIN qoy.'
          : hasPin
            ? 'Bacı-qardaşlarının sənin profilinə keçməsinin qarşısını alan PIN-i dəyiş.'
            : 'Bacı-qardaşlarının sənin profilinə keçməsinin qarşısını almaq üçün bir PIN qoy.'}
      </p>
      <div className="flex flex-col gap-3">
        {needsCurrent && <PinInput value={currentPin} onChange={setCurrentPin} placeholder="Hazırkı PIN" autoComplete="off" />}
        <PinInput value={newPin} onChange={setNewPin} placeholder="Yeni PIN" />
        <PinInput value={confirmPin} onChange={setConfirmPin} placeholder="Yeni PIN-i təsdiqlə" />
        <Button variant="primary" size="sm" onClick={save} loading={saving}>
          <KeyRound size={15} /> Yadda Saxla
        </Button>
      </div>
    </Card>
  );
}

/** The same palette grid + hide-toggle ThemeFab's own popup already offers,
 * duplicated here as a non-floating, always-reachable settings section —
 * explicitly requested so a child who has hidden the floating button (or
 * just prefers Settings) still has a way to change themes. Both write to
 * the exact same per-child store fields, so they can never drift apart. */
function ThemeSection() {
  const child = useActiveChild();
  const setChildTheme = useAppStore((s) => s.setChildTheme);
  const setThemeButtonHidden = useAppStore((s) => s.setThemeButtonHidden);

  if (!child) return null;

  const activeTheme = child.theme ?? CHILD_DEFAULT_THEME;
  const hidden = !!child.themeButtonHidden;

  return (
    <Card padding="lg">
      <CardTitle icon={<Palette size={18} aria-hidden />}>Tema</CardTitle>
      <p className="mb-4 mt-1 text-body-sm text-text-500">Tətbiqin görünüşünü özünə uyğun seç.</p>

      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
        {THEME_OPTIONS.map((t) => {
          const selected = t.id === activeTheme;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setChildTheme(t.id)}
              aria-pressed={selected}
              className={`press flex flex-col items-center gap-2 rounded-xl border-2 p-3 transition-colors ${
                selected ? 'border-primary bg-surface-alt' : 'border-border hover:bg-surface-alt'
              }`}
            >
              <span className="relative flex size-10 items-center justify-center rounded-full">
                <span
                  className="absolute inset-0 rounded-full"
                  style={{
                    background: `conic-gradient(${t.swatch[0]} 0deg 120deg, ${t.swatch[1]} 120deg 240deg, ${t.swatch[2]} 240deg 360deg)`,
                  }}
                />
                {selected && (
                  <span className="relative flex size-5 items-center justify-center rounded-full bg-white text-primary shadow-soft">
                    <Check size={12} />
                  </span>
                )}
              </span>
              <span className="text-caption font-bold text-text-700">{t.label}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-5 rounded-xl bg-surface-alt px-4 py-3">
        <Switch
          checked={!hidden}
          onChange={(shown) => setThemeButtonHidden(!shown)}
          label="Üzən tema düyməsini göstər"
        />
      </div>
    </Card>
  );
}
