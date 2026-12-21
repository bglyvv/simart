import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, Copy, Plus, RefreshCw, School, Trash2, UserMinus } from 'lucide-react';
import { toast } from 'sonner';
import TeacherShell from '../components/TeacherShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import LoadingState from '../components/ui/LoadingState';
import EmptyState from '../components/ui/EmptyState';
import ErrorState from '../components/ui/ErrorState';
import { isOffline } from '../lib/net';
import { useOpenMobileMenu } from '../components/AdminShell';
import { useTeacherStore } from '../store/useTeacherStore';
import {
  createClass,
  errorStatus,
  deleteClass,
  formatDateTime,
  getClass,
  listClasses,
  regenerateClassCode,
  removeClassMember,
  type ClassSummary,
} from '../lib/examService';

/** Text for a failed list load: only a real network failure blames the
 *  internet; an expired or refused session says so; anything else is generic. */
function loadErrorMessage(err: unknown, fallback: string): string {
  if (isOffline(err) || err instanceof TypeError) return 'İnternet bağlantısı yoxdur. Bağlantı bərpa olunanda yenidən cəhd edin.';
  const status = errorStatus(err);
  const text = err instanceof Error ? err.message : '';
  if (status === 401 || status === 403 || /\b40[13]\b|unauthori[sz]ed|forbidden/i.test(text)) {
    return 'Sessiyanın vaxtı bitib, yenidən daxil olun.';
  }
  return fallback;
}

/** /muellim/sinifler — classes with their join codes and rosters. A parent
 *  types the code in Settings to put their child in the class. */
export default function TeacherClassesPage() {
  const openMenu = useOpenMobileMenu();
  const token = useTeacherStore((s) => s.teacher?.token ?? '');
  const [classes, setClasses] = useState<ClassSummary[] | null>(null);
  const [open, setOpen] = useState<ClassSummary | null>(null);
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState<ClassSummary | null>(null);
  const [creating, setCreating] = useState(false);

  const [loadError, setLoadError] = useState('');

  const load = useCallback(() => {
    listClasses(token)
      .then((list) => {
        setClasses(list);
        setLoadError('');
      })
      .catch((err) => setLoadError(loadErrorMessage(err, 'Siniflər yüklənmədi.')));
  }, [token]);
  useEffect(load, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const c = await createClass(name.trim(), token);
      setName('');
      toast.success(`"${c.name}" yaradıldı. Kod: ${c.joinCode}`);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Yaratmaq alınmadı.');
    } finally {
      setCreating(false);
    }
  }

  async function toggle(c: ClassSummary) {
    if (open?.id === c.id) {
      setOpen(null);
      return;
    }
    try {
      setOpen(await getClass(c.id, token));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Açmaq alınmadı.');
    }
  }

  async function newCode(c: ClassSummary) {
    try {
      const updated = await regenerateClassCode(c.id, token);
      toast.success(`Yeni kod: ${updated.joinCode}. Köhnə kod artıq işləmir.`);
      load();
      if (open?.id === c.id) setOpen({ ...open, joinCode: updated.joinCode });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Alınmadı.');
    }
  }

  async function removeMember(c: ClassSummary, childId: string) {
    try {
      await removeClassMember(c.id, childId, token);
      setOpen(await getClass(c.id, token));
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Alınmadı.');
    }
  }

  return (
    <TeacherShell>
      <Topbar title="Siniflər" subtitle="Valideynlər kodu daxil edib uşağını sinfə qoşur" onMenuClick={openMenu} />
      <div className="flex flex-col gap-5 p-4 sm:p-8">
        <Card padding="lg">
          <form onSubmit={add} className="flex flex-col gap-3 sm:flex-row">
            <Input
              aria-label="Sinfin adı"
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Sinfin adı"
              maxLength={80}
            />
            <Button type="submit" className="shrink-0" loading={creating}>
              <Plus size={16} aria-hidden /> Sinif yarat
            </Button>
          </form>
        </Card>

        {loadError ? (
          <ErrorState
            message={loadError}
            onRetry={() => {
              setLoadError('');
              load();
            }}
          />
        ) : classes === null ? (
          <LoadingState />
        ) : classes.length === 0 ? (
          <EmptyState
            icon={<School size={22} />}
            title="Hələ sinif yoxdur."
            text="Yuxarıda sinfin adını yazıb yaradın, sonra kodu valideynlərə göndərin."
          />
        ) : (
          classes.map((c) => (
            <Card key={c.id} padding="lg">
              <div className="flex flex-wrap items-center gap-4">
                <div className="min-w-0 flex-1">
                  <h3 className="font-display text-body-lg font-semibold text-text-900">{c.name}</h3>
                  <p className="text-body-sm text-text-500">{c.memberCount} şagird</p>
                </div>
                <div className="flex flex-wrap items-center gap-1 sm:gap-2">
                  <span className="mr-1 rounded-sm bg-surface-alt px-4 py-2 font-mono text-xl font-bold tracking-[0.25em] text-text-900">{c.joinCode}</span>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard?.writeText(c.joinCode).then(() => toast.success('Kod kopyalandı.'))}
                    aria-label="Kodu kopyala"
                    title="Kodu kopyala"
                    className="press flex size-11 items-center justify-center rounded-sm text-text-500 transition-colors hover:bg-surface-alt hover:text-text-900"
                  >
                    <Copy size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => newCode(c)}
                    aria-label="Yeni kod yarat"
                    title="Yeni kod yarat"
                    className="press flex size-11 items-center justify-center rounded-sm text-text-500 transition-colors hover:bg-surface-alt hover:text-text-900"
                  >
                    <RefreshCw size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleting(c)}
                    aria-label="Sinfi sil"
                    title="Sinfi sil"
                    className="press flex size-11 items-center justify-center rounded-sm text-error transition-colors hover:bg-error-tint"
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => toggle(c)}
                    aria-label="Şagirdlər"
                    aria-expanded={open?.id === c.id}
                    title="Şagirdlər"
                    className="press flex size-11 items-center justify-center rounded-sm text-text-700 transition-colors hover:bg-surface-alt"
                  >
                    <ChevronDown
                      size={18}
                      aria-hidden
                      className={`transition-transform duration-200 ease-out ${open?.id === c.id ? 'rotate-180' : ''}`}
                    />
                  </button>
                </div>
              </div>
              {open?.id === c.id && (
                <div className="mt-4 border-t border-border pt-4">
                  {(open.members ?? []).length === 0 ? (
                    <p className="text-body-sm text-text-500">Hələ şagird qoşulmayıb. Kodu valideynlərə göndərin.</p>
                  ) : (
                    <ul className="flex flex-col divide-y divide-border-soft">
                      {open.members!.map((m) => (
                        <li key={m.childId} className="flex items-center gap-3 py-2.5 text-body-sm">
                          <div className="min-w-0 flex-1">
                            <p>
                              <span className="font-semibold text-text-900">{m.name}</span>
                              {m.age != null && <span className="text-text-500"> · {m.age} yaş</span>}
                            </p>
                            {m.school && (
                              <p className="break-words text-caption text-text-500 [overflow-wrap:anywhere]">{m.school}</p>
                            )}
                          </div>
                          <span className="shrink-0 text-caption text-text-500">qoşulub {formatDateTime(m.joinedAt)}</span>
                          <button
                            type="button"
                            onClick={() => removeMember(c, m.childId)}
                            aria-label={`${m.name} — sinifdən çıxar`}
                            title="Sinifdən çıxar"
                            className="press flex size-11 shrink-0 items-center justify-center rounded-sm text-text-500 transition-colors hover:bg-surface-alt hover:text-error"
                          >
                            <UserMinus size={15} aria-hidden />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </Card>
          ))
        )}
      </div>

      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Sinfi silmək?"
        tone="danger"
        confirmLabel="Sil"
        text={`"${deleting?.name ?? ''}" silinəcək və kodu işləməyəcək. Başlanmamış təyinatlar uşaqlardan gizlənəcək; artıq verilmiş cavablar və nəticələr qalır.`}
        onConfirm={async () => {
          const d = deleting;
          setDeleting(null);
          if (!d) return;
          try {
            await deleteClass(d.id, token);
            toast.success('Sinif silindi.');
            load();
          } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Alınmadı.');
          }
        }}
      />
    </TeacherShell>
  );
}
