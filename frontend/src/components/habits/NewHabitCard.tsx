import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Select from '../ui/Select';
import Input from '../ui/Input';
import { isOffline } from '../../lib/net';
import { useAppStore } from '../../store/useAppStore';
import {
  fetchHabitCategories,
  createFamilyHabitTask,
  MAX_FAMILY_TASKS,
  MAX_TASK_XP,
  type HabitCategory as BackendHabitCategory,
} from '../../lib/habitsService';

/** The parent's "Yeni Vərdiş" form (Settings → Uşaqlar). It lived on the
 * habits page while a parent could open it; that page is for child accounts
 * only now. Adds a family habit, with a per-child assignment picker
 * (HabitTaskAssignment, see backend/README.md) instead of silently going to
 * every child in the family. Capped at MAX_FAMILY_TASKS/family and
 * MAX_TASK_XP/task — enforced again server-side, this is just so the form
 * can disable itself instead of waiting on a 409/400 round trip. */
export default function NewHabitCard({
  familyId,
  token,
  activeChildId,
  onCreated,
  count,
  bare = false,
}: {
  familyId: string;
  token: string;
  activeChildId: string;
  onCreated?: () => void;
  /** The family's custom-habit count when the caller already has the list
   *  (FamilyHabitsCard); otherwise counted from the categories. */
  count?: number;
  /** Render the open form without its own card (inside another card). */
  bare?: boolean;
}) {
  const allChildren = useAppStore((s) => s.children).filter((c) => !!c.childId);
  const [categories, setCategories] = useState<BackendHabitCategory[] | null>(null);
  const [customCount, setCustomCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [xpValue, setXpValue] = useState('5');
  const [selectedChildIds, setSelectedChildIds] = useState<string[]>(() => [activeChildId]);
  const [submitting, setSubmitting] = useState(false);

  function load() {
    fetchHabitCategories({ familyId, token })
      .then((cats) => {
        setCategories(cats);
        setCategoryId((current) => current || cats[0]?.id || '');
        setCustomCount(cats.flatMap((c) => c.tasks.filter((t) => t.isCustom)).length);
      })
      .catch((err) => console.error('Vərdişlər yüklənmədi:', err));
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [familyId]);

  const usedCount = count ?? customCount;
  const atLimit = usedCount >= MAX_FAMILY_TASKS;

  function toggleChild(childId: string) {
    setSelectedChildIds((prev) =>
      prev.includes(childId) ? prev.filter((id) => id !== childId) : [...prev, childId],
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!categoryId) {
      toast.error('Kateqoriya seçin.');
      return;
    }
    if (!title.trim()) {
      toast.error('Vərdişin başlığı tələb olunur.');
      return;
    }
    const xp = Number(xpValue);
    if (!Number.isFinite(xp) || xp <= 0 || xp > MAX_TASK_XP) {
      toast.error(`XP 1 ilə ${MAX_TASK_XP} arasında olmalıdır.`);
      return;
    }
    if (selectedChildIds.length === 0) {
      toast.error('Ən azı bir uşaq seçin.');
      return;
    }
    setSubmitting(true);
    try {
      await createFamilyHabitTask(
        familyId,
        { categoryId, title: title.trim(), note: note.trim() || undefined, xpValue: xp, childIds: selectedChildIds },
        token,
      );
      toast.success(`"${title.trim()}" vərdişi əlavə edildi.`);
      setTitle('');
      setNote('');
      setXpValue('5');
      setSelectedChildIds([activeChildId]);
      setOpen(false);
      load();
      onCreated?.();
    } catch (err) {
      toast.error(isOffline(err) ? (err as Error).message : 'Vərdiş əlavə edilə bilmədi.');
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <Button onClick={() => setOpen(true)} variant="secondary" size="sm" disabled={atLimit || !categories}>
        <Plus size={15} /> {atLimit ? `Limitə çatdınız (${usedCount}/${MAX_FAMILY_TASKS})` : 'Yeni Vərdiş'}
      </Button>
    );
  }

  const form = (
    <>
      <div className="mb-1 flex items-center justify-between">
        <h3 className="font-display font-semibold text-text-900">Yeni Vərdiş</h3>
        {/* The list above shows the count when the caller passes it. */}
        {count === undefined && (
          <span className="text-caption font-bold tabular-nums text-text-500">{usedCount} / {MAX_FAMILY_TASKS}</span>
        )}
      </div>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">KATEQORİYA</span>
          <Select variant="bold"
            value={categoryId}
            onChange={setCategoryId}
            options={(categories ?? []).map((c) => ({ value: c.id, label: c.title }))}
          />
        </label>
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">BAŞLIQ</span>
          <Input
            variant="bold"
            size="sm"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Vərdişin adı"
          />
        </label>
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">QEYD (OPSİONAL)</span>
          <Input
            variant="bold"
            size="sm"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Qeyd"
          />
        </label>
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">XP (maks. {MAX_TASK_XP})</span>
          <Input
            variant="bold"
            size="sm"
            fullWidth={false}
            value={xpValue}
            onChange={(e) => setXpValue(e.target.value)}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_TASK_XP}
            className="w-28"
          />
        </label>
        {allChildren.length > 1 && (
          <fieldset>
            <legend className="mb-1.5 block text-caption font-bold text-text-700">KİMƏ AİD OLSUN</legend>
            <div className="flex flex-wrap gap-2">
              {allChildren.map((c) => {
                const selected = selectedChildIds.includes(c.childId!);
                return (
                  <button
                    key={c.localId}
                    type="button"
                    onClick={() => toggleChild(c.childId!)}
                    aria-pressed={selected}
                    className={`flex items-center gap-1.5 rounded-full border-2 px-3 py-1.5 text-body-sm font-semibold transition-colors ${
                      selected ? 'border-success bg-success-tint text-success' : 'border-border text-text-500'
                    }`}
                  >
                    {c.avatar && <span>{c.avatar}</span>}
                    <span>{c.name}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="success" loading={submitting}>
            <Sparkles size={14} /> Yarat
          </Button>
          <Button type="button" onClick={() => setOpen(false)} variant="ghost" size="sm">
            Ləğv et
          </Button>
        </div>
      </form>
    </>
  );
  return bare ? <div className="mt-2">{form}</div> : <Card padding="lg">{form}</Card>;
}
