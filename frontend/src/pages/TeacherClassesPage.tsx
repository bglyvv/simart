import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronUp, Copy, Plus, RefreshCw, Trash2, UserMinus } from 'lucide-react';
import { toast } from 'sonner';
import TeacherShell from '../components/TeacherShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import Modal from '../components/ui/Modal';
import { useOpenMobileMenu } from '../components/AdminShell';
import { useTeacherStore } from '../store/useTeacherStore';
import {
  createClass,
  deleteClass,
  formatDateTime,
  getClass,
  listClasses,
  regenerateClassCode,
  removeClassMember,
  type ClassSummary,
} from '../lib/examService';

/** /muellim/sinifler — classes with their join codes and rosters. A parent
 *  types the code in Settings to put their child in the class. */
export default function TeacherClassesPage() {
  const openMenu = useOpenMobileMenu();
  const token = useTeacherStore((s) => s.teacher?.token ?? '');
  const [classes, setClasses] = useState<ClassSummary[] | null>(null);
  const [open, setOpen] = useState<ClassSummary | null>(null);
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState<ClassSummary | null>(null);

  const load = useCallback(() => {
    listClasses(token)
      .then(setClasses)
      .catch((err) => {
        setClasses([]);
        toast.error(err.message);
      });
  }, [token]);
  useEffect(load, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      const c = await createClass(name.trim(), token);
      setName('');
      toast.success(`"${c.name}" yaradıldı. Kod: ${c.joinCode}`);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Yaratmaq alınmadı.');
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
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Sinfin adı" maxLength={80} />
            <Button type="submit" className="shrink-0">
              <Plus size={16} /> Sinif yarat
            </Button>
          </form>
        </Card>

        {classes === null ? (
          <p className="text-body-sm text-text-500">Yüklənir...</p>
        ) : classes.length === 0 ? (
          <p className="text-body-sm text-text-500">Hələ sinif yoxdur.</p>
        ) : (
          classes.map((c) => (
            <Card key={c.id} padding="lg">
              <div className="flex flex-wrap items-center gap-4">
                <div className="min-w-0 flex-1">
                  <h3 className="font-display text-body-lg font-semibold text-text-900">{c.name}</h3>
                  <p className="text-body-sm text-text-500">{c.memberCount} şagird</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-sm bg-surface-alt px-4 py-2 font-mono text-xl font-bold tracking-[0.25em] text-text-900">{c.joinCode}</span>
                  <button
                    onClick={() => navigator.clipboard?.writeText(c.joinCode).then(() => toast.success('Kod kopyalandı.'))}
                    aria-label="Kodu kopyala"
                    className="flex size-10 items-center justify-center rounded-sm text-text-500 hover:bg-surface-alt"
                  >
                    <Copy size={16} />
                  </button>
                  <button onClick={() => newCode(c)} aria-label="Yeni kod" title="Yeni kod yarat" className="flex size-10 items-center justify-center rounded-sm text-text-500 hover:bg-surface-alt">
                    <RefreshCw size={16} />
                  </button>
                  <button onClick={() => setDeleting(c)} aria-label="Sinfi sil" className="flex size-10 items-center justify-center rounded-sm text-error hover:bg-error-tint">
                    <Trash2 size={16} />
                  </button>
                  <button onClick={() => toggle(c)} aria-label="Şagirdlər" className="flex size-10 items-center justify-center rounded-sm text-text-700 hover:bg-surface-alt">
                    {open?.id === c.id ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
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
                          <span className="font-semibold text-text-900">{m.name}</span>
                          <span className="text-text-500">{m.age != null ? `${m.age} yaş` : ''}</span>
                          <span className="ml-auto text-caption text-text-400">qoşulub {formatDateTime(m.joinedAt)}</span>
                          <button onClick={() => removeMember(c, m.childId)} aria-label="Sinifdən çıxar" className="flex size-9 items-center justify-center rounded-sm text-text-400 hover:bg-surface-alt hover:text-error">
                            <UserMinus size={15} />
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

      <Modal open={!!deleting} onClose={() => setDeleting(null)} title="Sinfi silmək?">
        <p className="text-body text-text-700">
          "{deleting?.name}" silinəcək və kodu işləməyəcək. Başlanmamış təyinatlar uşaqlardan gizlənəcək; artıq verilmiş cavablar və nəticələr qalır.
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="outline" onClick={() => setDeleting(null)}>
            Ləğv et
          </Button>
          <Button
            variant="danger"
            onClick={async () => {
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
          >
            Sil
          </Button>
        </div>
      </Modal>
    </TeacherShell>
  );
}
