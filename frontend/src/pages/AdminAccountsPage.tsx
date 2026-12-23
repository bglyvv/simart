import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Pencil, Check, X, UserX, RotateCcw, Archive, Users } from 'lucide-react';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/PageTopbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import Input from '../components/ui/Input';
import Select from '../components/ui/Select';
import Tabs from '../components/ui/Tabs';
import LoadingState from '../components/ui/LoadingState';
import EmptyState from '../components/ui/EmptyState';
import ErrorState from '../components/ui/ErrorState';
import { isOffline } from '../lib/net';
import { useAdminStore } from '../store/useAdminStore';
import {
  fetchFamilies,
  fetchDeactivatedFamilies,
  deactivateFamily,
  reactivateFamily,
  updateParent,
  updateChild,
  type FamilySummary,
} from '../lib/adminService';
import { formatAzDate } from '../lib/date';
import { regionOptions } from '../lib/regions';
import SchoolField from '../components/SchoolField';

/** Text for a failed load: only a real network failure blames the internet
 *  (adminService uses plain fetch, so that's a TypeError); 401/403 means the
 *  admin session expired; anything else is generic. */
function loadErrorMessage(err: unknown): string {
  if (isOffline(err) || err instanceof TypeError) return 'İnternet bağlantısı yoxdur. Bağlantı bərpa olunanda yenidən cəhd edin.';
  const text = err instanceof Error ? err.message : '';
  if (/\b40[13]\b|unauthori[sz]ed|forbidden/i.test(text)) return 'Sessiyanın vaxtı bitib, yenidən daxil olun.';
  return 'Hesablar yüklənmədi.';
}

export default function AdminAccountsPage() {
  const openMenu = useOpenMobileMenu();
  const admin = useAdminStore((s) => s.admin);

  const [activeTab, setActiveTab] = useState<'active' | 'deactivated'>('active');
  const [families, setFamilies] = useState<FamilySummary[] | null>(null);
  const [deactivated, setDeactivated] = useState<FamilySummary[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [deactivateTarget, setDeactivateTarget] = useState<FamilySummary | null>(null);
  const [busyFamilyId, setBusyFamilyId] = useState<string | null>(null);

  function loadActive() {
    if (!admin) return;
    setLoadError('');
    fetchFamilies(admin.token)
      .then(setFamilies)
      .catch((err) => {
        console.error('Hesablar yüklənmədi:', err);
        setLoadError(loadErrorMessage(err));
      });
  }

  function loadDeactivated() {
    if (!admin) return;
    setLoadError('');
    fetchDeactivatedFamilies(admin.token)
      .then(setDeactivated)
      .catch((err) => {
        console.error('Deaktiv hesablar yüklənmədi:', err);
        setLoadError(loadErrorMessage(err));
      });
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(loadActive, [admin]);

  function handleSelectTab(tab: 'active' | 'deactivated') {
    setActiveTab(tab);
    if (tab === 'deactivated' && deactivated === null) loadDeactivated();
  }

  async function confirmDeactivate() {
    if (!deactivateTarget || !admin) return;
    setBusyFamilyId(deactivateTarget.familyId);
    try {
      await deactivateFamily(deactivateTarget.familyId, admin.token);
      setFamilies((rows) => rows?.filter((f) => f.familyId !== deactivateTarget.familyId) ?? rows);
      setDeactivated(null);
      toast.success('Hesab deaktiv edildi.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Deaktiv etmək mümkün olmadı.');
    } finally {
      setBusyFamilyId(null);
      setDeactivateTarget(null);
    }
  }

  async function handleReactivate(family: FamilySummary) {
    if (!admin) return;
    setBusyFamilyId(family.familyId);
    try {
      await reactivateFamily(family.familyId, admin.token);
      setDeactivated((rows) => rows?.filter((f) => f.familyId !== family.familyId) ?? rows);
      setFamilies(null);
      loadActive();
      toast.success('Hesab bərpa edildi.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Bərpa etmək mümkün olmadı.');
    } finally {
      setBusyFamilyId(null);
    }
  }

  const totalParents = families?.reduce((sum, f) => sum + f.parents.length, 0) ?? 0;
  const totalChildren = families?.reduce((sum, f) => sum + f.children.length, 0) ?? 0;

  return (
    <AdminShell>
      <Topbar title="Hesablar" subtitle="Qeydiyyatdan keçmiş ailələr" onMenuClick={openMenu} />

      <main className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-8">
        <div className="mb-6 grid grid-cols-3 gap-4">
          <StatCard label="Ailələr" value={families?.length ?? '—'} />
          <StatCard label="Valideynlər" value={totalParents || '—'} />
          <StatCard label="Uşaqlar" value={totalChildren || '—'} />
        </div>

        <div className="mb-5">
          <Tabs
            ariaLabel="Hesablar"
            idPrefix="accounts"
            tabs={[
              { key: 'active', label: 'Aktiv' },
              { key: 'deactivated', label: 'Deaktiv edilmiş' },
            ]}
            active={activeTab}
            onChange={handleSelectTab}
          />
        </div>

        {loadError && (
          <ErrorState
            message={loadError}
            onRetry={activeTab === 'active' ? loadActive : loadDeactivated}
          />
        )}

        {activeTab === 'active' && (
          <>
            {!families && !loadError && <LoadingState />}
            {families && families.length === 0 && (
              <EmptyState icon={<Users size={22} />} title="Hələ heç bir ailə qeydiyyatdan keçməyib." />
            )}
            <div className="flex flex-col gap-3">
              {families?.map((family) => (
                <FamilyCard
                  key={family.familyId}
                  family={family}
                  token={admin?.token ?? ''}
                  busy={busyFamilyId === family.familyId}
                  onDeactivate={() => setDeactivateTarget(family)}
                  onParentSaved={(parentId, fullName) =>
                    setFamilies((rows) =>
                      rows?.map((f) =>
                        f.familyId !== family.familyId
                          ? f
                          : { ...f, parents: f.parents.map((p) => (p.parentId === parentId ? { ...p, fullName } : p)) },
                      ) ?? rows,
                    )
                  }
                  onChildSaved={(childId, name, city, school) =>
                    setFamilies((rows) =>
                      rows?.map((f) =>
                        f.familyId !== family.familyId
                          ? f
                          : { ...f, children: f.children.map((c) => (c.childId === childId ? { ...c, name, city, school } : c)) },
                      ) ?? rows,
                    )
                  }
                />
              ))}
            </div>
          </>
        )}

        {activeTab === 'deactivated' && (
          <>
            {!deactivated && !loadError && <LoadingState />}
            {deactivated && deactivated.length === 0 && (
              <EmptyState icon={<Archive size={22} />} title="Deaktiv edilmiş hesab yoxdur." />
            )}
            <div className="flex flex-col gap-3">
              {deactivated?.map((family) => (
                <Card key={family.familyId} padding="lg">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      {family.parents.map((p) => (
                        <p key={p.parentId} className="text-body-sm font-bold text-text-900">
                          {p.fullName} <span className="font-normal text-text-500">· {p.email}</span>
                        </p>
                      ))}
                      <p className="mt-1 text-caption text-text-500">
                        {family.children.length} uşaq ·{' '}
                        {family.deactivatedAt ? formatAzDate(new Date(family.deactivatedAt)) : '—'} tarixində deaktiv edilib
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="success"
                      loading={busyFamilyId === family.familyId}
                      loadingLabel="Bərpa olunur…"
                      onClick={() => handleReactivate(family)}
                    >
                      <RotateCcw size={14} aria-hidden /> Bərpa et
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          </>
        )}
      </main>

      <ConfirmDialog
        open={!!deactivateTarget}
        onClose={() => setDeactivateTarget(null)}
        onConfirm={confirmDeactivate}
        title="Hesabı deaktiv et"
        tone="danger"
        confirmLabel="Deaktiv et"
        loading={!!busyFamilyId}
        text={
          deactivateTarget && (
            <>
              <b>{deactivateTarget.parents.map((p) => p.fullName).join(', ') || 'Bu ailə'}</b> hesabı deaktiv edilsin?
              Valideyn(lər) daxil ola bilməyəcək və {deactivateTarget.children.length} uşaq profili müvəqqəti
              gizlədiləcək. İstənilən vaxt "Deaktiv edilmiş" bölməsindən bərpa edilə bilər.
            </>
          )
        }
      />
    </AdminShell>
  );
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <Card padding="md">
      <p className="text-caption font-bold tracking-wide text-text-500">{label}</p>
      <p className="mt-1 text-h3 font-display font-semibold text-text-900">{value}</p>
    </Card>
  );
}

function FamilyCard({
  family,
  token,
  busy,
  onDeactivate,
  onParentSaved,
  onChildSaved,
}: {
  family: FamilySummary;
  token: string;
  busy: boolean;
  onDeactivate: () => void;
  onParentSaved: (parentId: string, fullName: string) => void;
  onChildSaved: (childId: string, name: string, city: string, school: string | null) => void;
}) {
  return (
    <Card padding="lg">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-2">
          {family.parents.map((parent) => (
            <ParentRow key={parent.parentId} parent={parent} token={token} onSaved={onParentSaved} />
          ))}
          {family.parents.length === 0 && <p className="text-body-sm text-text-500">Valideyn tapılmadı</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-caption text-text-500">Qeydiyyat: {formatAzDate(new Date(family.createdAt))}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={onDeactivate}>
            <UserX size={14} /> Deaktiv et
          </Button>
        </div>
      </div>

      {family.children.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {family.children.map((child) => (
            <ChildRow key={child.childId} child={child} token={token} onSaved={onChildSaved} />
          ))}
        </div>
      ) : (
        <p className="text-caption text-text-500">Hələ uşaq profili əlavə edilməyib.</p>
      )}
    </Card>
  );
}

function ParentRow({
  parent,
  token,
  onSaved,
}: {
  parent: FamilySummary['parents'][number];
  token: string;
  onSaved: (parentId: string, fullName: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(parent.fullName);
  const [saving, setSaving] = useState(false);

  async function save() {
    const trimmed = draft.trim();
    if (!trimmed) {
      toast.error('Ad boş ola bilməz.');
      return;
    }
    setSaving(true);
    try {
      await updateParent(parent.parentId, trimmed, token);
      onSaved(parent.parentId, trimmed);
      setEditing(false);
      toast.success('Yeniləndi.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Yenilənmədi.');
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div className="flex items-center gap-2">
        <Input
          variant="bold"
          size="sm"
          fullWidth={false}
          className="w-48"
          aria-label="Valideynin adı"
          autoComplete="off"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save()}
          autoFocus
        />
        <RowIconButton onClick={save} disabled={saving} tone="success" label="Yadda saxla">
          <Check size={16} />
        </RowIconButton>
        <RowIconButton onClick={() => { setDraft(parent.fullName); setEditing(false); }} label="Ləğv et">
          <X size={16} />
        </RowIconButton>
      </div>
    );
  }

  return (
    <div className="group flex items-center gap-2">
      <p className="text-body-sm font-bold text-text-900">{parent.fullName}</p>
      <p className="text-caption text-text-500">· {parent.email}</p>
      <EditPencil onClick={() => setEditing(true)} label="Adı redaktə et" />
    </div>
  );
}

function ChildRow({
  child,
  token,
  onSaved,
}: {
  child: FamilySummary['children'][number];
  token: string;
  onSaved: (childId: string, name: string, city: string, school: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(child.name);
  const [city, setCity] = useState(child.city);
  const [school, setSchool] = useState(child.school ?? '');
  const [saving, setSaving] = useState(false);
  // The child's saved value stays selectable even when it isn't in the list
  // (free text typed before the dropdown existed).
  const cityOptions = useMemo(() => regionOptions(child.city), [child.city]);

  async function save() {
    const trimmedName = name.trim();
    const trimmedCity = city.trim();
    if (!trimmedName || !trimmedCity) {
      toast.error('Ad və şəhər / rayon boş ola bilməz.');
      return;
    }
    const trimmedSchool = school.trim() || null;
    setSaving(true);
    try {
      await updateChild(child.childId, trimmedName, trimmedCity, token, trimmedSchool);
      onSaved(child.childId, trimmedName, trimmedCity, trimmedSchool);
      setEditing(false);
      toast.success('Yeniləndi.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Yenilənmədi.');
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Input
          variant="bold"
          size="sm"
          fullWidth={false}
          className="w-32"
          aria-label="Uşağın adı"
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
        <Select
          variant="bold"
          size="sm"
          fullWidth={false}
          className="w-40"
          aria-label="Şəhər / rayon"
          value={city}
          onChange={setCity}
          options={cityOptions}
          searchable
          searchPlaceholder="Şəhər və ya rayon axtar…"
          placeholder="Şəhər / rayon"
        />
        <SchoolField
          layout="inline"
          variant="bold"
          value={school}
          onChange={setSchool}
          className="w-full sm:w-72"
        />
        <RowIconButton onClick={save} disabled={saving} tone="success" label="Yadda saxla">
          <Check size={16} />
        </RowIconButton>
        <RowIconButton
          onClick={() => { setName(child.name); setCity(child.city); setSchool(child.school ?? ''); setEditing(false); }}
          label="Ləğv et"
        >
          <X size={16} />
        </RowIconButton>
      </div>
    );
  }

  return (
    <div className="group flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="rounded-full bg-surface-alt px-3 py-1.5 text-caption font-bold text-primary">
        {child.name} · {child.city}
      </span>
      {child.school && (
        <span className="min-w-0 break-words text-caption text-text-500 [overflow-wrap:anywhere]">{child.school}</span>
      )}
      <EditPencil onClick={() => setEditing(true)} label="Adı, şəhəri və məktəbi redaktə et" />
    </div>
  );
}

/** The pencil that opens an inline edit. Always visible on touch screens
 *  and small widths; on desktop it appears on row hover or keyboard focus. */
function EditPencil({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex size-9 shrink-0 items-center justify-center rounded-full text-text-500 transition-[opacity,background-color] duration-150 hover:bg-surface-alt hover:text-text-900 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
    >
      <Pencil size={14} aria-hidden />
    </button>
  );
}

function RowIconButton({
  onClick,
  disabled,
  label,
  tone = 'neutral',
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  label: string;
  tone?: 'neutral' | 'success';
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`press flex size-11 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-alt disabled:opacity-50 ${
        tone === 'success' ? 'text-success' : 'text-text-500 hover:text-text-900'
      }`}
    >
      {children}
    </button>
  );
}
