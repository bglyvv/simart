import { useEffect, useState, type FormEvent } from 'react';
import { GraduationCap, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import Card from '../ui/Card';
import Button from '../ui/Button';
import { useActiveChild, type ChildProfile } from '../../store/useAppStore';
import {
  childClasses,
  childExams,
  formatScore,
  joinClass,
  leaveClass,
  STATUS_LABEL,
  type ChildClass,
  type ChildExam,
} from '../../lib/examService';

/** Settings → "Siniflər": a parent puts a child in a teacher's class with the
 *  join code, sees the child's classes (and can leave one), and the child's
 *  latest exam results. */
export default function ClassesCard({ childOptions, token }: { childOptions: ChildProfile[]; token: string }) {
  const activeChild = useActiveChild();
  const [selectedLocalId, setSelectedLocalId] = useState(() =>
    activeChild && childOptions.some((c) => c.localId === activeChild.localId) ? activeChild.localId : childOptions[0].localId,
  );
  const selected = childOptions.find((c) => c.localId === selectedLocalId) ?? childOptions[0];
  const childId = selected.childId ?? '';
  const [classes, setClasses] = useState<ChildClass[] | null>(null);
  const [exams, setExams] = useState<ChildExam[]>([]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!childId) return;
    let cancelled = false;
    Promise.all([childClasses(childId, token), childExams(childId, token)])
      .then(([c, e]) => {
        if (cancelled) return;
        setClasses(c);
        setExams(e.filter((x) => x.status === 'graded' || x.status === 'pending_review').slice(0, 5));
      })
      .catch((err) => {
        if (!cancelled) {
          setClasses([]);
          toast.error(err.message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [childId, token, reload]);

  async function join(e: FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    try {
      const c = await joinClass(code.trim(), childId, token);
      toast.success(`${selected.name} "${c.name}" sinfinə qoşuldu.`);
      setCode('');
      setReload((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Qoşulmaq alınmadı.');
    } finally {
      setBusy(false);
    }
  }

  async function leave(c: ChildClass) {
    try {
      await leaveClass(c.id, childId, token);
      toast.success(`"${c.name}" sinfindən çıxıldı.`);
      setReload((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Alınmadı.');
    }
  }

  return (
    <Card padding="lg">
      <h3 className="mb-1 font-display font-semibold text-text-900">Siniflər və imtahanlar</h3>
      <p className="mb-4 text-body-sm text-text-500">
        Müəllimin verdiyi sinif kodunu daxil edin — sinfin imtahanları uşağın "İmtahanlar" bölməsində görünəcək.
      </p>
      {childOptions.length > 1 && (
        <label className="mb-3 block">
          <span className="mb-1.5 block text-caption font-bold text-text-700">UŞAQ</span>
          <select
            value={selectedLocalId}
            onChange={(e) => setSelectedLocalId(e.target.value)}
            className="h-11 w-full rounded-xl border-2 border-border bg-surface px-3 text-body-sm text-text-900 outline-none focus:border-primary"
          >
            {childOptions.map((c) => (
              <option key={c.localId} value={c.localId}>
                {c.avatar} {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <form onSubmit={join} className="flex gap-3">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="Sinif kodu"
          maxLength={8}
          aria-label="Sinif kodu"
          className="h-12 w-40 rounded-xl border-2 border-border bg-surface px-4 font-mono text-body font-bold tracking-[0.2em] text-text-900 outline-none focus:border-primary"
        />
        <Button type="submit" disabled={busy || code.trim().length < 6}>
          <GraduationCap size={15} /> Qoşul
        </Button>
      </form>

      {classes && classes.length > 0 && (
        <ul className="mt-4 flex flex-col divide-y divide-border-soft">
          {classes.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2.5 text-body-sm">
              <span className="font-semibold text-text-900">{c.name}</span>
              {c.teacherName && <span className="text-text-500">· {c.teacherName}</span>}
              <button onClick={() => leave(c)} className="ml-auto flex items-center gap-1 text-caption font-semibold text-text-500 hover:text-error">
                <LogOut size={13} /> Çıx
              </button>
            </li>
          ))}
        </ul>
      )}

      {exams.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <p className="mb-2 text-caption font-bold tracking-wide text-text-500">SON NƏTİCƏLƏR</p>
          <ul className="flex flex-col gap-1.5">
            {exams.map((e) => (
              <li key={e.assignmentId} className="flex items-center gap-3 text-body-sm">
                <span className="min-w-0 flex-1 truncate text-text-900">{e.title}</span>
                <span className="shrink-0 text-text-700">
                  {e.status === 'graded' && e.resultsVisible
                    ? `${formatScore(e.score)} / ${e.maxScore} · +${e.xpAwarded} XP`
                    : e.status === 'graded'
                      ? 'Nəticə elan olunmayıb'
                      : STATUS_LABEL[e.status]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
