import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, GraduationCap, KeyRound, Plus, RotateCcw, School, UserX, X } from 'lucide-react';
import { toast } from 'sonner';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/PageTopbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import Field from '../components/ui/Field';
import Modal from '../components/ui/Modal';
import Tabs from '../components/ui/Tabs';
import Badge from '../components/ui/Badge';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import LoadingState from '../components/ui/LoadingState';
import EmptyState from '../components/ui/EmptyState';
import { formatDateTime } from '../lib/examService';
import { SITE_HOST } from '../lib/siteUrl';
import { useAdminStore } from '../store/useAdminStore';
import {
  approveTeacher,
  createTeacher,
  rejectTeacher,
  deactivateTeacher,
  listTeachers,
  reactivateTeacher,
  resetTeacherPassword,
  type Teacher,
  type TeacherStatus,
} from '../lib/teacherService';

type TabKey = 'pending' | 'active' | 'rejected' | 'deactivated';

const STATUS_BADGE: Record<TeacherStatus, { label: string; tone: 'amber' | 'green' | 'red' | 'purple' }> = {
  pending: { label: 'Təsdiq gözləyir', tone: 'amber' },
  active: { label: 'Aktiv', tone: 'green' },
  rejected: { label: 'Rədd edildi', tone: 'red' },
};

const DEACTIVATED_BADGE = { label: 'Deaktiv', tone: 'purple' as const };

const EMPTY_TEXT: Record<TabKey, string> = {
  pending: 'Gözləyən müraciət yoxdur.',
  active: 'Hələ aktiv müəllim yoxdur.',
  rejected: 'Rədd edilmiş müraciət yoxdur.',
  deactivated: 'Deaktiv edilmiş müəllim yoxdur.',
};

/** /admin/teachers — teachers sign up on /muellim/qeydiyyat and wait here
 *  for approval («Gözləyənlər», first); the admin approves or rejects them,
 *  creates accounts directly (active at once), deactivates/reactivates them
 *  and resets passwords. */
export default function AdminTeachersPage() {
  const openMenu = useOpenMobileMenu();
  const token = useAdminStore((s) => s.admin?.token ?? '');
  const [tab, setTab] = useState<TabKey>('pending');
  // Every non-deactivated teacher (split into the first three tabs here, so
  // the pending count is always known), and the deactivated ones.
  const [current, setCurrent] = useState<Teacher[] | null>(null);
  const [deactivated, setDeactivated] = useState<Teacher[] | null>(null);
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const [creating, setCreating] = useState(false);
  const [deactivating, setDeactivating] = useState<Teacher | null>(null);
  const [rejecting, setRejecting] = useState<Teacher | null>(null);
  const [resetting, setResetting] = useState<Teacher | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  // On the first load with nothing pending, open «Aktiv» instead.
  const firstLoad = useRef(true);

  const loadCurrent = useCallback(() => {
    listTeachers(token)
      .then((list) => {
        setCurrent(list);
        if (firstLoad.current) {
          firstLoad.current = false;
          if (!list.some((t) => t.status === 'pending')) setTab('active');
        }
      })
      .catch((err) => {
        setCurrent((prev) => prev ?? []);
        toast.error(err.message);
      });
  }, [token]);
  const loadDeactivated = useCallback(() => {
    listTeachers(token, true)
      .then(setDeactivated)
      .catch((err) => {
        setDeactivated((prev) => prev ?? []);
        toast.error(err.message);
      });
  }, [token]);
  useEffect(loadCurrent, [loadCurrent]);
  useEffect(() => {
    if (tab === 'deactivated' && deactivated === null) loadDeactivated();
  }, [tab, deactivated, loadDeactivated]);

  function load() {
    loadCurrent();
    if (deactivated !== null) loadDeactivated();
  }

  const pendingCount = current?.filter((t) => t.status === 'pending').length ?? 0;
  const teachers = tab === 'deactivated' ? deactivated : current?.filter((t) => t.status === tab) ?? null;

  async function create(e: FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const t = await createTeacher(form, token);
      toast.success(`${t.fullName} üçün hesab yaradıldı. Giriş: ${SITE_HOST}/muellim/giris`);
      setForm({ fullName: '', email: '', password: '' });
      loadCurrent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Yaratmaq alınmadı.');
    } finally {
      setCreating(false);
    }
  }

  async function act(id: string, action: () => Promise<void>, success: string) {
    setBusyId(id);
    try {
      await action();
      toast.success(success);
    } catch (err) {
      // 404/409: someone else changed it meanwhile; the reload shows how.
      toast.error(err instanceof Error ? err.message : 'Alınmadı.');
    } finally {
      setBusyId(null);
      load();
    }
  }

  return (
    <AdminShell>
      <Topbar title="Müəllimlər" subtitle="Müəllim hesabları və qeydiyyat müraciətləri" onMenuClick={openMenu} />
      <div className="flex flex-col gap-5 p-4 sm:p-8">
        <Card padding="lg">
          <h3 className="mb-1 font-display font-semibold text-text-900">Yeni müəllim</h3>
          <p className="mb-4 text-body-sm text-text-500">
            Müəllim bu e-poçt və ilkin şifrə ilə daxil olur, sonra şifrəni öz panelində dəyişə bilər.
          </p>
          <form onSubmit={create} className="grid gap-3 sm:grid-cols-3">
            <Field label="Ad Soyad">
              <Input autoComplete="off" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} placeholder="Ad Soyad" />
            </Field>
            <Field label="E-poçt">
              <Input
                type="email"
                inputMode="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="E-poçt"
              />
            </Field>
            <Field label="İlkin şifrə" hint="Ən azı 8 simvol">
              <Input
                autoComplete="new-password"
                autoCapitalize="none"
                spellCheck={false}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="Şifrə"
              />
            </Field>
            <div className="sm:col-span-3">
              <Button
                type="submit"
                loading={creating}
                disabled={!form.fullName || !form.email || form.password.length < 8}
              >
                <Plus size={16} aria-hidden /> Hesab yarat
              </Button>
            </div>
          </form>
        </Card>

        <Tabs
          ariaLabel="Müəllimlər"
          idPrefix="teachers"
          tabs={[
            { key: 'pending', label: pendingCount ? `Gözləyənlər (${pendingCount})` : 'Gözləyənlər' },
            { key: 'active', label: 'Aktiv' },
            { key: 'rejected', label: 'Rədd edilənlər' },
            { key: 'deactivated', label: 'Deaktiv edilmiş' },
          ]}
          active={tab}
          onChange={setTab}
        />
        {teachers === null ? (
          <LoadingState />
        ) : teachers.length === 0 ? (
          <EmptyState icon={<GraduationCap size={22} />} title={EMPTY_TEXT[tab]} />
        ) : (
          <Card padding="md">
            <ul className="flex flex-col divide-y divide-border-soft">
              {teachers.map((t) => {
                // A deactivated teacher can't log in whatever its status:
                // show that, with the stored status as a small note.
                const badge = tab === 'deactivated' ? DEACTIVATED_BADGE : STATUS_BADGE[t.status] ?? STATUS_BADGE.active;
                const busy = busyId === t.teacherId;
                const deactivateButton = (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDeactivating(t)}>
                    <UserX size={14} aria-hidden className="text-error" /> Deaktiv et
                  </Button>
                );
                return (
                  <li key={t.teacherId} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-[min(100%,15rem)] flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-text-900 [overflow-wrap:anywhere]">{t.fullName}</p>
                        <Badge tone={badge.tone} className={`!px-2 !py-0.5 ${tab === 'deactivated' ? '!bg-gray-100 !text-gray-600' : ''}`}>
                          {badge.label}
                        </Badge>
                      </div>
                      <p className="text-body-sm text-text-500 [overflow-wrap:anywhere]">{t.email}</p>
                      {t.school && (
                        <p className="mt-0.5 flex items-start gap-1.5 text-body-sm text-text-500">
                          <School size={14} aria-hidden className="mt-0.5 shrink-0" />
                          <span className="[overflow-wrap:anywhere]">{t.school}</span>
                        </p>
                      )}
                      <p className="mt-0.5 text-caption text-text-400">
                        {tab === 'deactivated'
                          ? `Deaktiv edilib: ${formatDateTime(t.deactivatedAt)} · Bərpadan sonra: ${(STATUS_BADGE[t.status] ?? STATUS_BADGE.active).label.toLowerCase()}`
                          : `Qeydiyyat: ${formatDateTime(t.createdAt)}`}
                        {tab !== 'deactivated' && t.status !== 'pending' && t.reviewedAt
                          ? ` · ${t.status === 'active' ? 'Təsdiqlənib' : 'Rədd edilib'}: ${formatDateTime(t.reviewedAt)}`
                          : ''}
                      </p>
                    </div>
                    {tab === 'deactivated' ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={busy}
                        onClick={() => act(t.teacherId, () => reactivateTeacher(t.teacherId, token), 'Hesab yenidən aktivdir.')}
                      >
                        <RotateCcw size={14} aria-hidden /> Bərpa et
                      </Button>
                    ) : t.status === 'pending' ? (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          loading={busy}
                          onClick={() => act(t.teacherId, () => approveTeacher(t.teacherId, token), `${t.fullName} təsdiqləndi. İndi daxil ola bilər.`)}
                        >
                          <Check size={14} aria-hidden /> Təsdiqlə
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setRejecting(t)}>
                          <X size={14} aria-hidden className="text-error" /> Rədd et
                        </Button>
                      </div>
                    ) : t.status === 'rejected' ? (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy}
                          onClick={() => act(t.teacherId, () => approveTeacher(t.teacherId, token), `${t.fullName} təsdiqləndi. İndi daxil ola bilər.`)}
                        >
                          <Check size={14} aria-hidden /> Təsdiqlə
                        </Button>
                        {deactivateButton}
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setResetting(t)}>
                          <KeyRound size={14} aria-hidden /> Şifrəni sıfırla
                        </Button>
                        {deactivateButton}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>

      <ConfirmDialog
        open={!!deactivating}
        onClose={() => setDeactivating(null)}
        title="Müəllimi deaktiv etmək?"
        tone="danger"
        confirmLabel="Deaktiv et"
        text={`${deactivating?.fullName ?? ''} daxil ola bilməyəcək. İmtahanları, sinifləri və nəticələr qalır; istənilən vaxt bərpa edə bilərsiniz.`}
        onConfirm={() => {
          const t = deactivating;
          setDeactivating(null);
          if (t) act(t.teacherId, () => deactivateTeacher(t.teacherId, token), 'Hesab deaktiv edildi.');
        }}
      />

      <ConfirmDialog
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title="Müraciəti rədd etmək?"
        tone="danger"
        confirmLabel="Rədd et"
        text={`${rejecting?.fullName ?? ''} müəllim kimi daxil ola bilməyəcək. Fikrinizi dəyişsəniz, «Rədd edilənlər» bölməsindən sonradan təsdiqləyə bilərsiniz.`}
        onConfirm={() => {
          const t = rejecting;
          setRejecting(null);
          if (t) act(t.teacherId, () => rejectTeacher(t.teacherId, token), 'Müraciət rədd edildi.');
        }}
      />

      <Modal open={!!resetting} onClose={() => setResetting(null)} title="Şifrəni sıfırla">
        <p className="mb-4 text-body-sm text-text-500">{resetting?.fullName} üçün yeni şifrə təyin edin və ona çatdırın.</p>
        <Input
          aria-label="Yeni şifrə"
          autoComplete="new-password"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="Yeni şifrə (ən azı 8 simvol)"
        />
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" size="sm" onClick={() => setResetting(null)}>
            Ləğv et
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={newPassword.length < 8}
            onClick={() => {
              const t = resetting;
              const pw = newPassword;
              setResetting(null);
              setNewPassword('');
              if (t) act(t.teacherId, () => resetTeacherPassword(t.teacherId, pw, token), 'Şifrə yeniləndi.');
            }}
          >
            Yadda saxla
          </Button>
        </div>
      </Modal>
    </AdminShell>
  );
}
