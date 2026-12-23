import { useEffect, useState, type FormEvent } from 'react';
import { Plus, ListChecks, Pencil, HelpCircle, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/PageTopbar';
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
import { useAdminSessionCheck } from '../lib/useAdminSessionCheck';
import Modal from '../components/ui/Modal';
import Textarea from '../components/ui/Textarea';
import HabitQuestionsEditor from '../components/habits/HabitQuestionsEditor';
import { draftsFromAdmin, draftsToInput, type DraftQuestion } from '../components/habits/questionDrafts';
import { isOffline } from '../lib/net';
import {
  fetchHabitCategories,
  createHabitCategory,
  addHabitTask,
  fetchAdminHabitTask,
  updateHabitTask,
  HabitsApiError,
  HABIT_ANIM_ICONS,
  MAX_TARGET_COUNT,
  type HabitAnimIcon,
  type HabitCategory,
  type HabitTask,
} from '../lib/habitsService';
import HabitProgressIcon from '../components/habits/HabitProgressIcon';
import { HABIT_ANIM_ICON_LABELS } from '../components/habits/habitAnimIcons';

/** Azerbaijani text for a failed admin write. The backend's own text is shown
 *  only for validation answers (400/409/422), which it writes in Azerbaijani;
 *  everything else maps by status, so no English technical line ever shows. */
function adminErrorText(err: unknown, fallback: string, notFound = 'Tapşırıq tapılmadı.'): string {
  if (isOffline(err)) return (err as Error).message;
  if (err instanceof HabitsApiError) {
    if (err.status === 401 || err.status === 403) return 'Sessiyanın vaxtı bitib, yenidən daxil olun.';
    if (err.status === 404) return notFound;
    if ((err.status === 400 || err.status === 409 || err.status === 422) && err.serverMessage) return err.serverMessage;
  }
  return fallback;
}

const PARTS_ERROR = `Hissə sayı 1 ilə ${MAX_TARGET_COUNT} arasında olmalıdır.`;

/** The parts count typed in the form, or null when it isn't 1–20. */
function parseParts(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_TARGET_COUNT ? n : null;
}

const ANIM_ICON_OPTIONS = [
  { value: '', label: 'Yoxdur' },
  ...HABIT_ANIM_ICONS.map((key) => ({ value: key, label: HABIT_ANIM_ICON_LABELS[key] })),
];

/** "Hissə sayı" (how many taps fill the habit) and "Animasiya ikonu", with a
 *  live preview of the icon half full. Shared by the add form and the edit
 *  window. */
function PartsFields({
  parts,
  onPartsChange,
  animIcon,
  onAnimIconChange,
  disabled,
}: {
  parts: string;
  onPartsChange: (v: string) => void;
  animIcon: HabitAnimIcon | '';
  onAnimIconChange: (v: HabitAnimIcon | '') => void;
  disabled?: boolean;
}) {
  const parsed = parseParts(parts);
  const n = parsed ?? 1;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="w-28">
        <span className="mb-1.5 block text-caption font-bold text-text-700">HİSSƏ SAYI</span>
        <Input
          variant="bold"
          size="sm"
          className="tabular-nums"
          value={parts}
          onChange={(e) => onPartsChange(e.target.value)}
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_TARGET_COUNT}
          disabled={disabled}
        />
      </label>
      <div className="min-w-0 flex-1 sm:max-w-60">
        <span className="mb-1.5 block text-caption font-bold text-text-700">
          ANİMASİYA İKONU
        </span>
        <Select
          variant="bold"
          value={animIcon}
          onChange={(v) => onAnimIconChange(v as HabitAnimIcon | '')}
          options={ANIM_ICON_OPTIONS}
          disabled={disabled}
          aria-label="Animasiya ikonu"
        />
      </div>
      {animIcon && (
        <span
          className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface ring-1 ring-border-soft"
          title="Önizləmə"
        >
          <HabitProgressIcon icon={animIcon} level={0.6} segments={n} size={34} />
        </span>
      )}
      <p className="basis-full text-caption text-text-500">
        {parsed === null
          ? `1 ilə ${MAX_TARGET_COUNT} arasında bir rəqəm yazın.`
          : parsed > 1
            ? `Uşaq vərdişi ${parsed} toxunuşla tamamlayır; XP sonuncuda verilir.`
            : 'Bir toxunuşla tamamlanır.'}
      </p>
    </div>
  );
}

const ICON_OPTIONS = ['water', 'brain', 'handshake', 'check-circle', 'timer', 'star', 'trophy', 'puzzle'];

export default function AdminHabitsPage() {
  useAdminSessionCheck();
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
      toast.error(adminErrorText(err, 'Kateqoriya yaradıla bilmədi.'));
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
  const [editing, setEditing] = useState<HabitTask | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  // Counts openings; part of the window's key, so every opening starts fresh
  // (no unsaved edits or old load error from the last time).
  const [editOpening, setEditOpening] = useState(0);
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
            <div key={task.id} className="flex items-start gap-3 rounded-xl bg-surface-alt px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="break-words text-body-sm font-bold text-text-900">{task.title}</p>
                {task.note && (
                  <p className="mt-0.5 whitespace-pre-line break-words text-caption text-text-500">{task.note}</p>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center">
                {(task.questions?.length ?? 0) > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2.5 py-1 text-caption font-bold text-purple-700">
                    <HelpCircle size={12} aria-hidden /> {task.questions!.length} sual
                  </span>
                )}
                {(task.targetCount ?? 1) > 1 && (
                  <span
                    className="rounded-full bg-blue-50 px-2.5 py-1 text-caption font-bold tabular-nums text-blue-700"
                    title={`${task.targetCount} hissə`}
                  >
                    ×{task.targetCount}
                  </span>
                )}
                <span className="rounded-full bg-amber-100 px-2.5 py-1 text-caption font-bold text-amber-text">
                  +{task.xpValue} XP
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditing(task);
                  setEditOpen(true);
                  setEditOpening((n) => n + 1);
                }}
                aria-label={`"${task.title}" tapşırığını redaktə et`}
                title="Redaktə et"
                className="press focus-ring -my-1 flex size-10 shrink-0 items-center justify-center rounded-lg text-text-500 hover:bg-surface hover:text-text-900"
              >
                <Pencil size={16} aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}

      <AddTaskForm categoryId={category.id} onAdded={onTaskAdded} />

      {editing && (
        <EditTaskModal
          key={`${editing.id}-${editOpening}`}
          open={editOpen}
          task={editing}
          onClose={() => setEditOpen(false)}
          onSaved={() => {
            setEditOpen(false);
            onTaskAdded();
          }}
        />
      )}
    </Card>
  );
}

function AddTaskForm({ categoryId, onAdded }: { categoryId: string; onAdded: () => void }) {
  const admin = useAdminStore((s) => s.admin);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [xpValue, setXpValue] = useState('3');
  const [questions, setQuestions] = useState<DraftQuestion[]>([]);
  const [showQuestions, setShowQuestions] = useState(false);
  const [parts, setParts] = useState('1');
  const [animIcon, setAnimIcon] = useState<HabitAnimIcon | ''>('');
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
    const targetCount = parseParts(parts);
    if (targetCount === null) {
      toast.error(PARTS_ERROR);
      return;
    }
    setSubmitting(true);
    try {
      await addHabitTask(
        {
          categoryId,
          title: title.trim(),
          note: note.trim() || undefined,
          xpValue: xp,
          questions: questions.length > 0 ? draftsToInput(questions) : undefined,
          targetCount,
          animIcon: animIcon || null,
        },
        admin.token,
      );
      toast.success(`"${title.trim()}" tapşırığı əlavə edildi.`);
      setTitle('');
      setNote('');
      setXpValue('3');
      setQuestions([]);
      setShowQuestions(false);
      setParts('1');
      setAnimIcon('');
      onAdded();
    } catch (err) {
      toast.error(adminErrorText(err, 'Tapşırıq əlavə edilə bilmədi.', 'Kateqoriya tapılmadı.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-3 border-t border-border-soft pt-4">
      <div className="flex flex-col gap-2 sm:flex-row">
      <Input
        variant="bold"
        size="sm"
        fullWidth={false}
        className="w-full sm:w-auto sm:min-w-0 sm:flex-1"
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
        className="w-full sm:w-auto sm:min-w-0 sm:flex-1"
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
      </div>

      {/* The button comes after the parts fields, so on phones it's the last
          thing in the form rather than sitting between the fields. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <PartsFields
            parts={parts}
            onPartsChange={setParts}
            animIcon={animIcon}
            onAnimIconChange={setAnimIcon}
            disabled={submitting}
          />
        </div>
        <Button type="submit" loading={submitting} size="sm" variant="success" className="sm:mt-[1.375rem]">
          <Plus size={14} aria-hidden /> Əlavə Et
        </Button>
      </div>

      <div>
        <button
          type="button"
          onClick={() => setShowQuestions((v) => !v)}
          aria-expanded={showQuestions}
          className="press focus-ring inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-caption font-bold text-text-700 hover:bg-surface-alt"
        >
          <ChevronDown size={14} aria-hidden className={`transition-transform ${showQuestions ? 'rotate-180' : ''}`} />
          Suallar{questions.length > 0 ? ` (${questions.length})` : ' (opsional)'}
        </button>
        {showQuestions && (
          <div className="mt-2 rounded-xl bg-surface-alt p-3 sm:p-4">
            <HabitQuestionsEditor value={questions} onChange={setQuestions} disabled={submitting} />
          </div>
        )}
      </div>
    </form>
  );
}

/** Edit a catalog task: title, note, XP and its questions. The current
 *  questions (with correct marks) come from the admin-only task read; saving
 *  replaces them all. The backend's 400s are Azerbaijani and shown as is. */
function EditTaskModal({
  open,
  task,
  onClose,
  onSaved,
}: {
  open: boolean;
  task: HabitTask;
  onClose: () => void;
  onSaved: () => void;
}) {
  const admin = useAdminStore((s) => s.admin);
  const [title, setTitle] = useState(task.title);
  const [note, setNote] = useState(task.note ?? '');
  const [xpValue, setXpValue] = useState(String(task.xpValue));
  const [questions, setQuestions] = useState<DraftQuestion[] | null>(null);
  const [parts, setParts] = useState(String(task.targetCount ?? 1));
  const [animIcon, setAnimIcon] = useState<HabitAnimIcon | ''>(task.animIcon ?? '');
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function load() {
    if (!admin) return;
    setLoadError(false);
    fetchAdminHabitTask(task.id, admin.token)
      .then((full) => {
        setTitle(full.title);
        setNote(full.note ?? '');
        setXpValue(String(full.xpValue));
        setParts(String(full.targetCount ?? 1));
        setAnimIcon(full.animIcon ?? '');
        setQuestions(draftsFromAdmin(full.questions ?? []));
      })
      .catch((err) => {
        console.error('Tapşırıq yüklənmədi:', err);
        setLoadError(true);
      });
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [task.id]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!admin || !questions) return;
    const xp = Number(xpValue);
    if (!title.trim()) {
      setError('Tapşırığın başlığı tələb olunur.');
      return;
    }
    if (!Number.isFinite(xp) || xp <= 0) {
      setError('XP müsbət rəqəm olmalıdır.');
      return;
    }
    const targetCount = parseParts(parts);
    if (targetCount === null) {
      setError(PARTS_ERROR);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateHabitTask(
        task.id,
        {
          title: title.trim(),
          note: note.trim() || null,
          xpValue: xp,
          questions: draftsToInput(questions),
          targetCount,
          animIcon: animIcon || null,
        },
        admin.token,
      );
      toast.success(`"${title.trim()}" yadda saxlanıldı.`);
      onSaved();
    } catch (err) {
      setError(adminErrorText(err, 'Tapşırıq yadda saxlanılmadı.'));
    } finally {
      setSaving(false);
    }
  }

  const close = () => {
    if (!saving) onClose();
  };

  return (
    <Modal open={open} onClose={close} title="Tapşırığı redaktə et" size="lg">
      {!questions && !loadError && <LoadingState inline />}
      {loadError && <ErrorState inline message="Tapşırıq yüklənmədi." onRetry={load} />}
      {questions && (
        <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
          <label>
            <span className="mb-1.5 block text-caption font-bold text-text-700">BAŞLIQ</span>
            <Input
              variant="bold"
              size="sm"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoComplete="off"
              disabled={saving}
              placeholder="Tapşırığın başlığı"
            />
          </label>
          <label>
            <span className="mb-1.5 block text-caption font-bold text-text-700">QEYD</span>
            <Textarea
              variant="bold"
              size="sm"
              rows={3}
              resizable
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={saving}
              placeholder="Qeyd (opsional)"
            />
          </label>
          <label className="w-full sm:w-32">
            <span className="mb-1.5 block text-caption font-bold text-text-700">XP</span>
            <Input
              variant="bold"
              size="sm"
              className="tabular-nums"
              value={xpValue}
              onChange={(e) => setXpValue(e.target.value)}
              type="number"
              inputMode="numeric"
              min={1}
              disabled={saving}
            />
          </label>

          <PartsFields
            parts={parts}
            onPartsChange={setParts}
            animIcon={animIcon}
            onAnimIconChange={setAnimIcon}
            disabled={saving}
          />

          <div>
            <p className="mb-2 text-caption font-bold text-text-700">SUALLAR</p>
            <div className="rounded-xl bg-surface-alt p-3 sm:p-4">
              <HabitQuestionsEditor value={questions} onChange={setQuestions} disabled={saving} />
            </div>
          </div>

          {error && (
            <p role="alert" className="rounded-xl bg-error-tint px-4 py-3 text-body-sm font-semibold text-error">
              {error}
            </p>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" size="sm" onClick={close} disabled={saving}>
              Ləğv et
            </Button>
            <Button type="submit" size="sm" loading={saving}>
              Yadda saxla
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
