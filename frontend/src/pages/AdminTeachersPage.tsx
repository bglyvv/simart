import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { GraduationCap, KeyRound, Plus, RotateCcw, UserX } from 'lucide-react';
import { toast } from 'sonner';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import Field from '../components/ui/Field';
import Modal from '../components/ui/Modal';
import Tabs from '../components/ui/Tabs';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import LoadingState from '../components/ui/LoadingState';
import EmptyState from '../components/ui/EmptyState';
import { formatDateTime } from '../lib/examService';
import { useAdminStore } from '../store/useAdminStore';
import {
  createTeacher,
  deactivateTeacher,
  listTeachers,
  reactivateTeacher,
  resetTeacherPassword,
  type Teacher,
} from '../lib/teacherService';

/** /admin/teachers — the admin creates teacher accounts (there is no public
 *  signup), deactivates/reactivates them and resets passwords. */
export default function AdminTeachersPage() {
  const openMenu = useOpenMobileMenu();
  const token = useAdminStore((s) => s.admin?.token ?? '');
  const [tab, setTab] = useState<'active' | 'deactivated'>('active');
  const [teachers, setTeachers] = useState<Teacher[] | null>(null);
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const [creating, setCreating] = useState(false);
  const [deactivating, setDeactivating] = useState<Teacher | null>(null);
  const [resetting, setResetting] = useState<Teacher | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const load = useCallback(() => {
    listTeachers(token, tab === 'deactivated')
      .then(setTeachers)
      .catch((err) => {
        setTeachers([]);
        toast.error(err.message);
      });
  }, [token, tab]);
  useEffect(load, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const t = await createTeacher(form, token);
      toast.success(`${t.fullName} üçün hesab yaradıldı. Giriş: /muellim/giris`);
      setForm({ fullName: '', email: '', password: '' });
      if (tab === 'active') load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Yaratmaq alınmadı.');
    } finally {
      setCreating(false);
    }
  }

  async function act(action: () => Promise<void>, success: string) {
    try {
      await action();
      toast.success(success);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Alınmadı.');
    }
  }

  return (
    <AdminShell>
      <Topbar title="Müəllimlər" subtitle="Müəllim hesabları — imtahan və viktorina müəllifləri" onMenuClick={openMenu} />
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
            { key: 'active', label: 'Aktiv' },
            { key: 'deactivated', label: 'Deaktiv edilmiş' },
          ]}
          active={tab}
          onChange={(t) => {
            setTeachers(null);
            setTab(t);
          }}
        />
        {teachers === null ? (
          <LoadingState />
        ) : teachers.length === 0 ? (
          <EmptyState
            icon={<GraduationCap size={22} />}
            title={tab === 'active' ? 'Hələ müəllim yoxdur.' : 'Deaktiv edilmiş müəllim yoxdur.'}
          />
        ) : (
          <Card padding="md">
            <ul className="flex flex-col divide-y divide-border-soft">
              {teachers.map((t) => (
                <li key={t.teacherId} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-text-900">{t.fullName}</p>
                    <p className="text-body-sm text-text-500">
                      {t.email} · {tab === 'active' ? `yaradılıb ${formatDateTime(t.createdAt)}` : `deaktiv ${formatDateTime(t.deactivatedAt)}`}
                    </p>
                  </div>
                  {tab === 'active' ? (
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => setResetting(t)}>
                        <KeyRound size={14} aria-hidden /> Şifrəni sıfırla
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeactivating(t)}>
                        <UserX size={14} aria-hidden className="text-error" /> Deaktiv et
                      </Button>
                    </div>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={() => act(() => reactivateTeacher(t.teacherId, token), 'Hesab yenidən aktivdir.')}>
                      <RotateCcw size={14} aria-hidden /> Bərpa et
                    </Button>
                  )}
                </li>
              ))}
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
          if (t) act(() => deactivateTeacher(t.teacherId, token), 'Hesab deaktiv edildi.');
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
              if (t) act(() => resetTeacherPassword(t.teacherId, pw, token), 'Şifrə yeniləndi.');
            }}
          >
            Yadda saxla
          </Button>
        </div>
      </Modal>
    </AdminShell>
  );
}
