import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyRound, Pencil, Plus, RotateCcw, ShieldCheck, UserX } from 'lucide-react';
import { toast } from 'sonner';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/PageTopbar';
import {
  AddAdminForm,
  ChangeOwnPasswordForm,
  RenameAdminForm,
  ResetAdminPasswordForm,
} from '../components/admins/AdminForms';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import Tabs from '../components/ui/Tabs';
import Badge from '../components/ui/Badge';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import LoadingState from '../components/ui/LoadingState';
import EmptyState from '../components/ui/EmptyState';
import ErrorState from '../components/ui/ErrorState';
import { formatDateTime } from '../lib/examService';
import {
  AdminApiError,
  changeOwnAdminPassword,
  createAdmin,
  deactivateAdmin,
  listAdmins,
  reactivateAdmin,
  renameAdmin,
  resetAdminPassword,
  type ManagedAdmin,
} from '../lib/adminService';
import { useAdminStore } from '../store/useAdminStore';

type TabKey = 'active' | 'deactivated';
type Dialog = { kind: 'add' } | { kind: 'rename' | 'reset' | 'own-password' | 'deactivate'; admin: ManagedAdmin };

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Əməliyyat alınmadı.');

/** The token at the moment of the call. An ended session (401) is handled in
 *  lib/adminSession.ts, for every admin page. */
const currentToken = () => useAdminStore.getState().admin?.token ?? '';

/** /admin/admins — the admin accounts. There are no roles and no signup: an
 *  admin adds, renames, deactivates and reactivates the others and resets
 *  their passwords. On your own row you can only rename yourself and change
 *  your password. The main admin's (`isSeed`) password can't be changed here,
 *  by anyone. */
export default function AdminAdminsPage() {
  const openMenu = useOpenMobileMenu();
  const [tab, setTab] = useState<TabKey>('active');
  const [admins, setAdmins] = useState<ManagedAdmin[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // A dialog's request is running: it can't be dismissed meanwhile.
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const loadSeq = useRef(0);

  const load = useCallback(() => {
    const seq = ++loadSeq.current;
    return listAdmins(currentToken())
      .then((list) => {
        if (seq !== loadSeq.current) return;
        setAdmins(list);
        setLoadError('');
      })
      .catch((err) => {
        if (seq === loadSeq.current) setLoadError(messageOf(err));
      });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function retry() {
    setRetrying(true);
    await load();
    setRetrying(false);
  }

  const shown = admins?.filter((a) => a.active === (tab === 'active')) ?? null;
  const close = () => {
    if (!saving) setDialog(null);
  };

  /** The row (and the button that had focus) is gone from this tab. */
  function focusTab() {
    requestAnimationFrame(() => document.getElementById(`admins-tab-${tab}`)?.focus());
  }

  /** For the dialogs' forms: they show the error themselves. A 404 means
   *  someone changed the list meanwhile, and `seed_admin_password` that the
   *  list is out of date, so it is reloaded too. */
  async function submit<T>(call: (token: string) => Promise<T>, onDone: (result: T) => void) {
    try {
      const result = await call(currentToken());
      onDone(result);
      setDialog(null);
      void load();
    } catch (err) {
      if (err instanceof AdminApiError && (err.status === 404 || err.code === 'seed_admin_password')) void load();
      throw err;
    }
  }

  /** Deactivate and reactivate: no form, so errors go to a toast. */
  async function act(admin: ManagedAdmin, call: (token: string) => Promise<void>, success: string) {
    setBusyId(admin.id);
    let done = false;
    try {
      await call(currentToken());
      done = true;
      toast.success(success);
    } catch (err) {
      toast.error(messageOf(err));
    }
    await load();
    setBusyId(null);
    setDialog(null);
    if (done) focusTab();
  }

  const formProps = { onCancel: close, onBusy: setSaving };
  const target = dialog && dialog.kind !== 'add' ? dialog.admin : null;

  return (
    <AdminShell>
      <Topbar title="Adminlər" subtitle="İdarəetmə panelinə girişi olan hesablar" onMenuClick={openMenu} />
      <div className="flex flex-col gap-5 p-4 sm:p-8">
        <Card padding="lg">
          <div className="flex flex-wrap items-center gap-4">
            <p className="min-w-[min(100%,15rem)] flex-1 text-body-sm text-text-500">
              Hər admin tam səlahiyyətlidir: tətbiqin bütün məlumatlarını və ortaq e-poçt qutusunu görür. Yalnız etibar etdiyiniz
              şəxsləri əlavə edin.
            </p>
            <Button size="sm" onClick={() => setDialog({ kind: 'add' })}>
              <Plus size={16} aria-hidden /> Admin əlavə et
            </Button>
          </div>
        </Card>

        <Tabs
          ariaLabel="Adminlər"
          idPrefix="admins"
          tabs={[
            { key: 'active', label: 'Aktiv' },
            { key: 'deactivated', label: 'Deaktiv edilmiş' },
          ]}
          active={tab}
          onChange={setTab}
        />
        <div role="tabpanel" aria-labelledby={`admins-tab-${tab}`} className="flex flex-col gap-4">
          {loadError && (
            <ErrorState message={loadError} onRetry={retry} retrying={retrying} inline={admins !== null} />
          )}
          {shown === null ? (
            !loadError && <LoadingState />
          ) : shown.length === 0 ? (
            <EmptyState
              icon={<ShieldCheck size={22} />}
              title={tab === 'active' ? 'Aktiv admin yoxdur.' : 'Deaktiv edilmiş admin yoxdur.'}
            />
          ) : (
            <Card padding="md">
              <ul className="flex flex-col divide-y divide-border-soft">
                {shown.map((a) => {
                  const busy = busyId === a.id;
                  return (
                    <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                      <div className="min-w-[min(100%,15rem)] flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-text-900 [overflow-wrap:anywhere]">{a.fullName}</p>
                          {a.isSelf && (
                            <Badge tone="dark" className="!px-2 !py-0.5">
                              Siz
                            </Badge>
                          )}
                          {a.isSeed && <Badge className="!px-2 !py-0.5">Əsas admin</Badge>}
                        </div>
                        <p className="text-body-sm text-text-500 [overflow-wrap:anywhere]">{a.email}</p>
                        {a.createdAt && (
                          <p className="mt-0.5 text-caption text-text-400">Əlavə edilib: {formatDateTime(a.createdAt)}</p>
                        )}
                        {a.isSeed && (
                          <p className="mt-0.5 text-caption text-text-500">Bu hesabın şifrəsi buradan dəyişdirilə bilməz.</p>
                        )}
                      </div>
                      {a.active ? (
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            aria-label={`${a.fullName}: adı dəyiş`}
                            onClick={() => setDialog({ kind: 'rename', admin: a })}
                          >
                            <Pencil size={14} aria-hidden /> Adı dəyiş
                          </Button>
                          {!a.isSeed && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              aria-label={`${a.fullName}: ${a.isSelf ? 'şifrəni dəyiş' : 'şifrəni sıfırla'}`}
                              onClick={() => setDialog({ kind: a.isSelf ? 'own-password' : 'reset', admin: a })}
                            >
                              <KeyRound size={14} aria-hidden /> {a.isSelf ? 'Şifrəni dəyiş' : 'Şifrəni sıfırla'}
                            </Button>
                          )}
                          {!a.isSelf && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              aria-label={`${a.fullName}: deaktiv et`}
                              onClick={() => setDialog({ kind: 'deactivate', admin: a })}
                            >
                              <UserX size={14} aria-hidden className="text-error" /> Deaktiv et
                            </Button>
                          )}
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy}
                          aria-label={`${a.fullName}: bərpa et`}
                          onClick={() => act(a, (t) => reactivateAdmin(a.id, t), `${a.fullName} yenidən daxil ola bilər.`)}
                        >
                          <RotateCcw size={14} aria-hidden /> Bərpa et
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </div>
      </div>

      <Modal open={dialog?.kind === 'add'} onClose={close} title="Yeni admin">
        <AddAdminForm
          {...formProps}
          onSend={(input) =>
            submit(
              (t) => createAdmin(input, t),
              (created) => {
                setTab('active');
                toast.success(`${created.fullName} admin kimi əlavə edildi.`);
              },
            )
          }
        />
      </Modal>

      <Modal open={dialog?.kind === 'rename'} onClose={close} title="Adı dəyiş">
        {target && (
          <RenameAdminForm
            {...formProps}
            initialName={target.fullName}
            onSend={(fullName) =>
              submit(
                (t) => renameAdmin(target.id, fullName, t),
                (saved) => {
                  // The sidebar shows your own name from the store.
                  const { admin, setAdmin } = useAdminStore.getState();
                  if (target.isSelf && admin) setAdmin({ ...admin, name: saved.fullName });
                  toast.success('Ad dəyişdirildi.');
                },
              )
            }
          />
        )}
      </Modal>

      <Modal open={dialog?.kind === 'reset'} onClose={close} title="Şifrəni sıfırla">
        {target && (
          <ResetAdminPasswordForm
            {...formProps}
            name={target.fullName}
            onSend={(password) =>
              submit(
                (t) => resetAdminPassword(target.id, password, t),
                () => toast.success(`${target.fullName} üçün şifrə yeniləndi.`),
              )
            }
          />
        )}
      </Modal>

      <Modal open={dialog?.kind === 'own-password'} onClose={close} title="Şifrəni dəyiş">
        {target && (
          <ChangeOwnPasswordForm
            {...formProps}
            email={target.email}
            onSend={(current, next) =>
              submit(
                (t) => changeOwnAdminPassword(current, next, t),
                ({ token }) => {
                  // The old token is refused from now on.
                  const { admin, setAdmin } = useAdminStore.getState();
                  if (admin) setAdmin({ ...admin, token });
                  toast.success('Şifrəniz dəyişdirildi.');
                },
              )
            }
          />
        )}
      </Modal>

      <ConfirmDialog
        open={dialog?.kind === 'deactivate'}
        onClose={close}
        title="Admini deaktiv etmək?"
        tone="danger"
        confirmLabel="Deaktiv et"
        loading={!!target && busyId === target.id}
        text={`${target?.fullName ?? ''} girişini dərhal itirəcək: açıq sessiyaları bağlanacaq, idarəetmə panelinə və ortaq e-poçt qutusuna daxil ola bilməyəcək. Hesabı sonra bərpa edə bilərsiniz.`}
        onConfirm={() => {
          if (target) void act(target, (t) => deactivateAdmin(target.id, t), `${target.fullName} deaktiv edildi.`);
        }}
      />
    </AdminShell>
  );
}
