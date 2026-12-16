import { useEffect, useState, type FormEvent } from 'react';
import { Plus, ListChecks } from 'lucide-react';
import { toast } from 'sonner';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Select from '../components/ui/Select';
import Input from '../components/ui/Input';
import LoadingState from '../components/ui/LoadingState';
import EmptyState from '../components/ui/EmptyState';
import ErrorState from '../components/ui/ErrorState';
import IconTile from '../components/ui/IconTile';
import { Icon } from '../lib/icons';
import { useAdminStore } from '../store/useAdminStore';
import { fetchHabitCategories, createHabitCategory, addHabitTask, type HabitCategory } from '../lib/habitsService';

const ICON_OPTIONS = ['water', 'brain', 'handshake', 'check-circle', 'timer', 'star', 'trophy', 'puzzle'];

export default function AdminHabitsPage() {
  const openMenu = useOpenMobileMenu();

  const [categories, setCategories] = useState<HabitCategory[] | null>(null);
  const [loadError, setLoadError] = useState(false);

  function loadCategories() {
    setLoadError(false);
    fetchHabitCategories()
      .then(setCategories)
      .catch((err) => {
        console.error('Kateqoriyalar yüklənmədi:', err);
        setLoadError(true);
      });
  }

  useEffect(loadCategories, []);

  return (
    <AdminShell>
      <Topbar title="Vərdişlər Kataloqu" subtitle="Kateqoriyalar və tapşırıqlar" onMenuClick={openMenu} />

      <main className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-8">
        <NewCategoryCard onCreated={loadCategories} />

        {!categories && !loadError && <LoadingState className="mt-6" />}
        {loadError && <ErrorState className="mt-6" message="Kateqoriyalar yüklənmədi." onRetry={loadCategories} />}

        {categories && categories.length === 0 && (
          <EmptyState
            className="mt-6"
            icon={<ListChecks size={22} />}
            title="Hələ heç bir kateqoriya yoxdur"
            text="Yuxarıdan birini yaradın."
          />
        )}

        <div className="mt-6 flex flex-col gap-5">
          {categories?.map((category) => (
            <CategoryCard key={category.id} category={category} onTaskAdded={loadCategories} />
          ))}
        </div>
      </main>
    </AdminShell>
  );
}

function NewCategoryCard({ onCreated }: { onCreated: () => void }) {
  const admin = useAdminStore((s) => s.admin);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [title, setTitle] = useState('');
  const [icon, setIcon] = useState(ICON_OPTIONS[0]);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!admin) return;
    if (!key.trim() || !title.trim()) {
      toast.error('Açar və başlıq tələb olunur.');
      return;
    }
    setSubmitting(true);
    try {
      await createHabitCategory({ key: key.trim(), title: title.trim(), icon }, admin.token);
      toast.success(`"${title.trim()}" kateqoriyası yaradıldı.`);
      setKey('');
      setTitle('');
      setOpen(false);
      onCreated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Kateqoriya yaradıla bilmədi.');
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <Button onClick={() => setOpen(true)} variant="secondary" size="sm">
        <Plus size={15} aria-hidden /> Yeni Kateqoriya
      </Button>
    );
  }

  return (
    <Card padding="lg">
      <h3 className="mb-4 font-display font-semibold text-text-900">Yeni Kateqoriya</h3>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex-1">
          <span className="mb-1.5 block text-caption font-bold text-text-700">AÇAR</span>
          <Input
            variant="bold"
            size="sm"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="physical"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
          />
        </label>
        <label className="flex-1">
          <span className="mb-1.5 block text-caption font-bold text-text-700">BAŞLIQ</span>
          <Input
            variant="bold"
            size="sm"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Fiziki Sağlamlıq"
            autoComplete="off"
          />
        </label>
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">İKONA</span>
          <Select variant="bold"
            value={icon}
            onChange={setIcon}
            fullWidth={false}
            className="w-full sm:w-44"
            options={ICON_OPTIONS.map((opt) => ({ value: opt, label: opt }))}
          />
        </label>
        <div className="flex gap-2">
          <Button type="submit" loading={submitting} size="sm">
            Yarat
          </Button>
          <Button type="button" onClick={() => setOpen(false)} variant="ghost" size="sm">
            Ləğv et
          </Button>
        </div>
      </form>
    </Card>
  );
}

function CategoryCard({ category, onTaskAdded }: { category: HabitCategory; onTaskAdded: () => void }) {
  return (
    <Card padding="lg">
      <div className="mb-4 flex items-center gap-3">
        <IconTile icon={<Icon name={category.icon} size={18} />} tint="purple-100" />
        <div className="min-w-0 flex-1">
          <p className="font-display font-semibold text-text-900">{category.title}</p>
          <p className="text-caption text-text-500">{category.key} · {category.tasks.length} tapşırıq</p>
        </div>
      </div>

      {category.tasks.length > 0 && (
        <div className="mb-4 flex flex-col gap-2">
          {category.tasks.map((task) => (
            <div key={task.id} className="flex items-center gap-3 rounded-xl bg-surface-alt px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm font-bold text-text-900">{task.title}</p>
                {task.note && <p className="truncate text-caption text-text-500">{task.note}</p>}
              </div>
              <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-caption font-bold text-amber-text">
                +{task.xpValue} XP
              </span>
            </div>
          ))}
        </div>
      )}

      <AddTaskForm categoryId={category.id} onAdded={onTaskAdded} />
    </Card>
  );
}

function AddTaskForm({ categoryId, onAdded }: { categoryId: string; onAdded: () => void }) {
  const admin = useAdminStore((s) => s.admin);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [xpValue, setXpValue] = useState('3');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!admin) return;
    const xp = Number(xpValue);
    if (!title.trim()) {
      toast.error('Tapşırığın başlığı tələb olunur.');
      return;
    }
    if (!Number.isFinite(xp) || xp <= 0) {
      toast.error('XP müsbət rəqəm olmalıdır.');
      return;
    }
    setSubmitting(true);
    try {
      await addHabitTask({ categoryId, title: title.trim(), note: note.trim() || undefined, xpValue: xp }, admin.token);
      toast.success(`"${title.trim()}" tapşırığı əlavə edildi.`);
      setTitle('');
      setNote('');
      setXpValue('3');
      onAdded();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Tapşırıq əlavə edilə bilmədi.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2 border-t border-border-soft pt-4 sm:flex-row">
      <Input
        variant="bold"
        size="sm"
        fullWidth={false}
        className="flex-1"
        aria-label="Tapşırığın başlığı"
        autoComplete="off"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Yeni tapşırıq başlığı"
      />
      <Input
        variant="bold"
        size="sm"
        fullWidth={false}
        className="flex-1"
        aria-label="Qeyd"
        autoComplete="off"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Qeyd (opsional)"
      />
      <Input
        variant="bold"
        size="sm"
        fullWidth={false}
        className="w-full tabular-nums sm:w-20"
        aria-label="XP"
        value={xpValue}
        onChange={(e) => setXpValue(e.target.value)}
        type="number"
        inputMode="numeric"
        min={1}
        placeholder="XP"
      />
      <Button type="submit" loading={submitting} size="sm" variant="success">
        <Plus size={14} aria-hidden /> Əlavə Et
      </Button>
    </form>
  );
}
