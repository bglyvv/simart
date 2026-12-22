import { useCallback, useEffect, useRef, useState } from 'react';
import { ListChecks, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Skeleton from '../ui/Skeleton';
import EmptyState from '../ui/EmptyState';
import ErrorState from '../ui/ErrorState';
import ConfirmDialog from '../ui/ConfirmDialog';
import NewHabitCard from './NewHabitCard';
import { useAppStore } from '../../store/useAppStore';
import { isOffline } from '../../lib/net';
import {
  fetchFamilyHabitTasks,
  deleteFamilyHabitTask,
  HabitsApiError,
  MAX_FAMILY_TASKS,
  type FamilyHabitTask,
} from '../../lib/habitsService';

/** Settings → Uşaqlar → «Fərdi Vərdişlər»: the family's own habits (title,
 *  category, XP, note and which children have it), a delete button per habit
 *  behind a ConfirmDialog, and the «Yeni Vərdiş» form under the list. The
 *  list is the source of the «N / 5» count, so a delete frees a slot in the
 *  form at once. Parent sessions only. */
export default function FamilyHabitsCard({
  familyId,
  token,
  activeChildId,
}: {
  familyId: string;
  token: string;
  activeChildId: string;
}) {
  const children = useAppStore((s) => s.children);
  const [tasks, setTasks] = useState<FamilyHabitTask[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reloading, setReloading] = useState(false);
  // The target stays set while the dialog closes, so its text doesn't blank
  // out during the exit animation.
  const [deleteTarget, setDeleteTarget] = useState<FamilyHabitTask | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Where focus goes once a deleted habit's row (and its trash button) is
  // gone: the next row's trash button, else the previous one, else the
  // heading. Applied after the dialog has closed.
  const pendingFocusRef = useRef<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (deleteOpen || target === null) return;
    pendingFocusRef.current = null;
    const btn = target
      ? document.querySelector<HTMLElement>(`[data-habit-delete="${CSS.escape(target)}"]`)
      : null;
    (btn ?? headingRef.current)?.focus();
  }, [tasks, deleteOpen]);

  const load = useCallback(
    () =>
      fetchFamilyHabitTasks(familyId, token)
        .then((list) => {
          setTasks(list);
          setLoadError(false);
        })
        .catch((err) => {
          console.error('Fərdi vərdişlər yüklənmədi:', err);
          setLoadError(true);
        }),
    [familyId, token],
  );

  useEffect(() => {
    void load();
  }, [load]);

  function retry() {
    setReloading(true);
    void load().finally(() => setReloading(false));
  }

  function childNames(ids: string[]): string {
    const names = ids
      .map((id) => children.find((c) => c.childId === id)?.name)
      .filter((n): n is string => !!n);
    return names.length > 0 ? names.join(', ') : '—';
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleting(true);
    try {
      await deleteFamilyHabitTask(familyId, target.id, token);
      const list = tasks ?? [];
      const i = list.findIndex((t) => t.id === target.id);
      pendingFocusRef.current = (list[i + 1] ?? list[i - 1])?.id ?? '';
      setTasks((prev) => (prev ?? []).filter((t) => t.id !== target.id));
      toast.success(`"${target.title}" vərdişi silindi.`);
    } catch (err) {
      if (err instanceof HabitsApiError && err.status === 404) {
        toast.error('Bu vərdiş artıq silinib.');
        void load();
      } else {
        toast.error(isOffline(err) ? (err as Error).message : 'Vərdiş silinə bilmədi.');
      }
    } finally {
      setDeleting(false);
      setDeleteOpen(false);
    }
  }

  const count = tasks?.length ?? 0;

  return (
    <Card padding="lg" data-tour="habits-new">
      <div className="flex items-center justify-between gap-3">
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="font-display text-h4 font-semibold text-text-900 focus:outline-none"
        >
          Fərdi Vərdişlər
        </h3>
        {tasks && (
          <span
            className="shrink-0 text-caption font-bold tabular-nums text-text-500"
            aria-label={`${count} / ${MAX_FAMILY_TASKS} vərdiş`}
          >
            {count} / {MAX_FAMILY_TASKS}
          </span>
        )}
      </div>
      <p className="mb-4 mt-1 text-body-sm text-text-500">
        Uşaqlarınız üçün öz vərdişinizi əlavə edin. Onlar vərdişlər səhifəsində görünəcək.
      </p>

      {tasks === null && !loadError && (
        <div className="mb-4 flex flex-col gap-2" aria-busy="true">
          <span className="sr-only">Yüklənir…</span>
          <Skeleton className="h-16 w-full" rounded="rounded-xl" />
          <Skeleton className="h-16 w-full" rounded="rounded-xl" />
        </div>
      )}

      {loadError && tasks === null && (
        <ErrorState
          inline
          className="mb-4"
          message="Fərdi vərdişlər yüklənmədi."
          onRetry={retry}
          retrying={reloading}
        />
      )}

      {tasks && tasks.length === 0 && (
        <EmptyState
          compact
          className="mb-2"
          icon={<ListChecks size={22} />}
          title="Hələ fərdi vərdiş yoxdur"
          text="İlk vərdişi aşağıdakı düymə ilə əlavə edin."
        />
      )}

      {tasks && tasks.length > 0 && (
        <ul className="mb-4 flex flex-col gap-2">
          {tasks.map((t) => (
            <li key={t.id} className="flex items-start gap-3 rounded-xl bg-surface-alt px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-body-sm font-bold text-text-900 [overflow-wrap:anywhere]">{t.title}</p>
                <p className="mt-0.5 text-caption text-text-500 [overflow-wrap:anywhere]">
                  {t.categoryTitle} · <span className="whitespace-nowrap font-semibold tabular-nums text-text-700">+{t.xpValue} XP</span>
                </p>
                {t.note && (
                  <p className="mt-1 whitespace-pre-line text-caption text-text-700 [overflow-wrap:anywhere]">{t.note}</p>
                )}
                <p className="mt-1 text-caption text-text-500 [overflow-wrap:anywhere]">
                  Kimə: <span className="font-semibold text-text-700">{childNames(t.childIds)}</span>
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0"
                data-habit-delete={t.id}
                onClick={() => {
                  setDeleteTarget(t);
                  setDeleteOpen(true);
                }}
                aria-label={`"${t.title}" vərdişini sil`}
                title="Sil"
              >
                <Trash2 size={16} aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <NewHabitCard
        bare
        familyId={familyId}
        token={token}
        activeChildId={activeChildId}
        count={tasks?.length}
        onCreated={() => void load()}
      />

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={confirmDelete}
        loading={deleting}
        tone="danger"
        title="Vərdiş silinsin?"
        text={
          deleteTarget
            ? `"${deleteTarget.title}" vərdişi silinəcək və uşaqlarınız onu artıq görməyəcək. Əvvəl qazanılmış XP saxlanılır.`
            : undefined
        }
        confirmLabel="Sil"
      />
    </Card>
  );
}
