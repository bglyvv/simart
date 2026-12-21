import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { GraduationCap } from 'lucide-react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { childClasses, joinClassSelf, type ChildClass } from '../../lib/examService';

/** A child account's own "Sinfə qoşul" (on /imtahanlar): its classes and a
 *  field for a teacher's class code. An unlinked child has no parent to do it
 *  from Settings, so the child joins with its own token. */
export default function ChildClassJoin({ childId, token, onJoined }: { childId: string; token: string; onJoined?: () => void }) {
  const [classes, setClasses] = useState<ChildClass[] | null>(null);
  const [code, setCode] = useState('');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    let cancelled = false;
    childClasses(childId, token)
      .then((list) => {
        if (!cancelled) setClasses(list);
      })
      .catch(() => {
        if (!cancelled) setClasses([]);
      });
    return () => {
      cancelled = true;
    };
  }, [childId, token]);

  async function join(e: FormEvent) {
    e.preventDefault();
    if (!code.trim()) {
      toast.error('Sinif kodunu daxil et.');
      return;
    }
    setJoining(true);
    try {
      const c = await joinClassSelf(code.trim(), token);
      setClasses((list) => [...(list ?? []).filter((x) => x.id !== c.id), c]);
      setCode('');
      toast.success(`«${c.name}» sinfinə qoşuldun.`);
      onJoined?.();
    } catch (err) {
      // The exam service's messages (and the offline one) are Azerbaijani.
      toast.error(err instanceof Error && err.message ? err.message : 'Qoşulmaq alınmadı.');
    } finally {
      setJoining(false);
    }
  }

  return (
    <Card padding="md" data-tour="exams-join-class">
      <div className="flex items-center gap-2">
        <GraduationCap size={18} aria-hidden className="text-text-700" />
        <h2 className="font-display text-body-lg font-semibold text-text-900">Sinfə qoşul</h2>
      </div>
      <p className="mt-1 text-body-sm text-text-500">Müəlliminin verdiyi sinif kodunu daxil et — sinfin imtahanları burada görünəcək.</p>
      <form onSubmit={join} className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="Sinif kodu"
          aria-label="Sinif kodu"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={20}
        />
        <Button type="submit" loading={joining} className="sm:flex-none">
          Qoşul
        </Button>
      </form>
      {classes && classes.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="Siniflərim">
          {classes.map((c) => (
            <li key={c.id} className="rounded-full bg-surface-alt px-3 py-1.5 text-body-sm font-semibold text-text-700">
              {c.name} <span className="font-normal text-text-500">· {c.teacherName}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
