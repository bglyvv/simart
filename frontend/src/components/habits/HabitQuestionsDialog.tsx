import { useRef, useState, type FormEvent } from 'react';
import { AlertCircle, Check } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import { isOffline } from '../../lib/net';
import { isWrongHabitAnswers, type HabitAnswer, type HabitQuestion } from '../../lib/habitsService';

/** The questions a child answers before a catalog habit ticks. All questions
 *  are shown at once; "Yoxla" turns on once each has an answer. On a wrong
 *  try (`onSubmit` throws a WrongHabitAnswersError) only the wrong questions
 *  are marked and cleared; right answers stay picked. The correct answers
 *  are never known here, so they can't be shown.
 *
 *  `onSubmit` does the completion call and, on success, closes the dialog
 *  and ticks the habit itself. Mount with a `key` per task so each opening
 *  starts empty. */
export default function HabitQuestionsDialog({
  open,
  taskTitle,
  questions,
  onClose,
  onSubmit,
}: {
  open: boolean;
  taskTitle: string;
  questions: HabitQuestion[];
  onClose: () => void;
  onSubmit: (answers: HabitAnswer[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [wrong, setWrong] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const allAnswered = questions.every((q) => (selected[q.id]?.length ?? 0) > 0);

  function pick(question: HabitQuestion, optionId: string, checked: boolean) {
    setSelected((prev) => {
      const current = prev[question.id] ?? [];
      const next = question.multiple
        ? checked
          ? [...current, optionId]
          : current.filter((id) => id !== optionId)
        : [optionId];
      return { ...prev, [question.id]: next };
    });
    // A new answer to a question marked wrong drops its mark.
    if (wrong.has(question.id)) {
      setWrong((prev) => {
        const next = new Set(prev);
        next.delete(question.id);
        return next;
      });
    }
    setError(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!allAnswered || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(questions.map((q) => ({ questionId: q.id, optionIds: selected[q.id] ?? [] })));
    } catch (err) {
      if (isWrongHabitAnswers(err)) {
        const wrongIds = new Set(err.wrongQuestionIds);
        setWrong(wrongIds);
        setSelected((prev) => {
          const next = { ...prev };
          wrongIds.forEach((id) => delete next[id]);
          return next;
        });
        // Bring the first wrong question into view and put focus on it.
        const first = questions.find((q) => wrongIds.has(q.id));
        if (first) {
          requestAnimationFrame(() => {
            const el = formRef.current?.querySelector<HTMLElement>(`[data-question="${first.id}"]`);
            el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            el?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
          });
        }
      } else {
        setError(isOffline(err) ? (err as Error).message : 'Cavablar yoxlanılmadı. Yenidən cəhd et.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  const close = () => {
    if (!submitting) onClose();
  };

  return (
    <Modal open={open} onClose={close} title={taskTitle} size="lg">
      <p className="text-body-sm text-text-500">
        Vərdişi tamamlamaq üçün bütün suallara düzgün cavab ver.
      </p>

      <form ref={formRef} onSubmit={handleSubmit} className="mt-5 flex flex-col gap-5">
        {wrong.size > 0 && (
          <p role="alert" className="flex items-center gap-2 rounded-xl bg-error-tint px-4 py-3 text-body-sm font-semibold text-error">
            <AlertCircle size={16} aria-hidden className="shrink-0" />
            {wrong.size === 1 ? '1 cavab yanlışdır.' : `${wrong.size} cavab yanlışdır.`} Yenidən cəhd et.
          </p>
        )}

        {questions.map((q, qi) => {
          const isWrong = wrong.has(q.id);
          const picked = selected[q.id] ?? [];
          const hintId = `hq-hint-${q.id}`;
          const wrongId = `hq-wrong-${q.id}`;
          return (
            <fieldset
              key={q.id}
              data-question={q.id}
              aria-describedby={[q.multiple ? hintId : '', isWrong ? wrongId : ''].filter(Boolean).join(' ') || undefined}
              aria-invalid={isWrong || undefined}
              className={`min-w-0 rounded-2xl border-2 p-4 transition-colors ${
                isWrong ? 'border-error bg-error-tint/40' : 'border-border-soft'
              }`}
            >
              <legend className="sr-only">
                {qi + 1}. {q.text}
              </legend>
              <p aria-hidden className="text-body font-semibold text-text-900">
                <span className="tabular-nums text-text-500">{qi + 1}.</span> {q.text}
              </p>
              {q.multiple && (
                <p id={hintId} className="mt-1 text-caption text-text-500">
                  Bir neçə düzgün cavab ola bilər
                </p>
              )}
              {isWrong && (
                <p id={wrongId} className="mt-1 flex items-center gap-1.5 text-caption font-bold text-error">
                  <AlertCircle size={13} aria-hidden /> Yanlışdır, yenidən cəhd et
                </p>
              )}

              <div className="mt-3 flex flex-col gap-2">
                {q.options.map((opt) => {
                  const checked = picked.includes(opt.id);
                  return (
                    <label
                      key={opt.id}
                      className={`press flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border-2 px-3 py-2.5 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary ${
                        checked ? 'border-primary bg-purple-50' : 'border-border hover:bg-surface-alt'
                      }`}
                    >
                      <input
                        type={q.multiple ? 'checkbox' : 'radio'}
                        name={`hq-${q.id}`}
                        value={opt.id}
                        checked={checked}
                        disabled={submitting}
                        onChange={(e) => pick(q, opt.id, e.target.checked)}
                        className="sr-only"
                      />
                      <span
                        aria-hidden
                        className={`flex size-5 shrink-0 items-center justify-center border-2 transition-colors ${
                          q.multiple ? 'rounded-md' : 'rounded-full'
                        } ${checked ? 'border-primary bg-primary text-white' : 'border-border bg-surface'}`}
                      >
                        {checked && (q.multiple ? <Check size={12} strokeWidth={3} /> : <span className="size-2 rounded-full bg-white" />)}
                      </span>
                      <span className="min-w-0 flex-1 break-words text-body-sm text-text-900">{opt.text}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          );
        })}

        {error && (
          <p role="alert" className="text-body-sm font-semibold text-error">
            {error}
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
          <Button type="button" variant="secondary" size="sm" onClick={close} disabled={submitting}>
            Ləğv et
          </Button>
          <Button type="submit" size="sm" loading={submitting} disabled={!allAnswered}>
            Yoxla
          </Button>
        </div>
        {!allAnswered && (
          <p className="-mt-3 text-right text-caption text-text-500">Bütün suallara cavab ver.</p>
        )}
      </form>
    </Modal>
  );
}
