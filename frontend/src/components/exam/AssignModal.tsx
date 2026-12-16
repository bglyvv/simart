import { useEffect, useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import LoadingState from '../ui/LoadingState';
import Input from '../ui/Input';
import Select from '../ui/Select';
import {
  createAssignment,
  deleteAssignment,
  formatDateTime,
  listAssignments,
  listClasses,
  type Assignment,
  type AssignmentInput,
  type ClassSummary,
  type ExamSummary,
} from '../../lib/examService';

/** Assign a published exam. A teacher picks one of their classes; the admin
 *  assigns to all children, optionally only an age range. Both can set a
 *  start time (children see it as upcoming until then) and a due date. Existing assignments are listed (removable until someone starts). */
export default function AssignModal({
  exam,
  role,
  token,
  onClose,
  onChanged,
}: {
  exam: ExamSummary;
  role: 'admin' | 'teacher';
  token: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [assignments, setAssignments] = useState<Assignment[] | null>(null);
  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [classId, setClassId] = useState('');
  const [minAge, setMinAge] = useState('');
  const [maxAge, setMaxAge] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listAssignments(exam.id, token)
      .then((a) => !cancelled && setAssignments(a))
      .catch((err) => toast.error(err.message));
    if (role === 'teacher') {
      listClasses(token)
        .then((c) => !cancelled && setClasses(c))
        .catch((err) => toast.error(err.message));
    }
    return () => {
      cancelled = true;
    };
  }, [exam.id, role, token]);

  const assignedClassIds = new Set((assignments ?? []).map((a) => a.classId));
  const freeClasses = classes.filter((c) => !assignedClassIds.has(c.id));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const input: AssignmentInput = {};
    if (role === 'teacher') {
      if (!classId) {
        toast.error('Sinif seçin.');
        return;
      }
      input.classId = classId;
    } else {
      if (minAge) input.minAge = Number(minAge);
      if (maxAge) input.maxAge = Number(maxAge);
    }
    if (startsAt) input.startsAt = new Date(startsAt).toISOString();
    if (dueAt) input.dueAt = new Date(dueAt).toISOString();
    setSaving(true);
    try {
      const a = await createAssignment(exam.id, input, token);
      const className = classes.find((c) => c.id === a.classId)?.name ?? null;
      setAssignments((list) => [...(list ?? []), { ...a, className }]);
      setClassId('');
      setStartsAt('');
      setDueAt('');
      toast.success('İmtahan təyin olundu.');
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Təyin etmək alınmadı.');
    } finally {
      setSaving(false);
    }
  }

  async function remove(a: Assignment) {
    try {
      await deleteAssignment(a.id, token);
      setAssignments((list) => (list ?? []).filter((x) => x.id !== a.id));
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Silmək alınmadı.');
    }
  }

  function label(a: Assignment) {
    if (a.className) return a.className;
    if (a.minAge || a.maxAge) return `Bütün uşaqlar · ${a.minAge ?? 3}–${a.maxAge ?? 18} yaş`;
    return 'Bütün uşaqlar';
  }

  return (
    <Modal open onClose={onClose} title={`Təyin et: ${exam.title}`}>
      <div className="flex flex-col gap-5">
        <div>
          <p className="mb-2 text-caption font-bold tracking-wide text-text-500">MÖVCUD TƏYİNATLAR</p>
          {assignments === null ? (
            <LoadingState inline />
          ) : assignments.length === 0 ? (
            <p className="text-body-sm text-text-500">Hələ təyin olunmayıb.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {assignments.map((a) => (
                <li key={a.id} className="flex items-center gap-3 rounded-sm border border-border p-3 text-body-sm">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-text-900">{label(a)}</p>
                    <p className="text-caption text-text-500">
                      {a.startsAt ? `Başlayır: ${formatDateTime(a.startsAt)} · ` : ''}
                      {a.dueAt ? `Son tarix: ${formatDateTime(a.dueAt)} · ` : ''}
                      {a.submittedCount} təhvil / {a.startedCount} başlayıb
                    </p>
                  </div>
                  {a.startedCount === 0 && (
                    <button
                      type="button"
                      onClick={() => remove(a)}
                      aria-label={`${label(a)} — təyinatı sil`}
                      title="Təyinatı sil"
                      className="press flex size-11 shrink-0 items-center justify-center rounded-sm text-error transition-colors hover:bg-error-tint"
                    >
                      <Trash2 size={15} aria-hidden />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <form onSubmit={submit} className="flex flex-col gap-3 border-t border-border pt-4">
          <p className="text-caption font-bold tracking-wide text-text-500">YENİ TƏYİNAT</p>
          {role === 'teacher' ? (
            freeClasses.length === 0 && classes.length === 0 ? (
              <p className="text-body-sm text-text-500">Əvvəlcə "Siniflər" bölməsində sinif yaradın.</p>
            ) : (
              <Select
                value={classId}
                onChange={setClassId}
                size="lg"
                aria-label="Sinif"
                options={[
                  { value: '', label: 'Sinif seçin' },
                  ...freeClasses.map((c) => ({ value: c.id, label: `${c.name} (${c.memberCount} şagird)` })),
                ]}
              />
            )
          ) : (
            <div className="flex items-center gap-3">
              <span className="text-body-sm text-text-700">Yaş:</span>
              <Input
                type="number"
                inputMode="numeric"
                min={3}
                max={18}
                value={minAge}
                onChange={(e) => setMinAge(e.target.value)}
                placeholder="ən az"
                aria-label="Ən az yaş"
                fullWidth={false}
                className="w-24 tabular-nums"
              />
              <span aria-hidden className="text-text-500">–</span>
              <Input
                type="number"
                inputMode="numeric"
                min={3}
                max={18}
                value={maxAge}
                onChange={(e) => setMaxAge(e.target.value)}
                placeholder="ən çox"
                aria-label="Ən çox yaş"
                fullWidth={false}
                className="w-24 tabular-nums"
              />
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-body-sm font-semibold text-text-700">Başlama vaxtı (istəyə bağlı)</span>
              <Input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-body-sm font-semibold text-text-700">Son tarix (istəyə bağlı)</span>
              <Input type="datetime-local" value={dueAt} min={startsAt || undefined} onChange={(e) => setDueAt(e.target.value)} />
            </label>
          </div>
          {startsAt && (
            <p className="text-caption text-text-500">
              Başlama vaxtına qədər imtahan uşaqlara "Gələcək" kimi görünür, son 24 saatda geri sayım göstərilir və vaxt çatanda avtomatik açılır.
            </p>
          )}
          {role === 'admin' && (
            <p className="text-caption text-text-500">Admin imtahanı bütün uşaqlara (seçilsə, yalnız bu yaşda olanlara) görünür.</p>
          )}
          <Button type="submit" loading={saving}>
            Təyin et
          </Button>
        </form>
      </div>
    </Modal>
  );
}
