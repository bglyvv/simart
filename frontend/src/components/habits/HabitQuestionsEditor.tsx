import { Plus, Trash2, X } from 'lucide-react';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { MAX_QUESTION_OPTIONS, MAX_TASK_QUESTIONS, MIN_QUESTION_OPTIONS } from '../../lib/habitsService';
import { emptyOption, emptyQuestion, type DraftOption, type DraftQuestion } from './questionDrafts';

/** The admin's editor for a catalog habit's multiple-choice questions: add or
 *  remove questions (up to 10), 2–6 options each, the correct option(s)
 *  marked with a checkbox. */
export default function HabitQuestionsEditor({
  value,
  onChange,
  disabled = false,
}: {
  value: DraftQuestion[];
  onChange: (next: DraftQuestion[]) => void;
  disabled?: boolean;
}) {
  function updateQuestion(key: string, patch: (q: DraftQuestion) => DraftQuestion) {
    onChange(value.map((q) => (q.key === key ? patch(q) : q)));
  }

  function updateOption(qKey: string, oKey: string, patch: Partial<DraftOption>) {
    updateQuestion(qKey, (q) => ({
      ...q,
      options: q.options.map((o) => (o.key === oKey ? { ...o, ...patch } : o)),
    }));
  }

  return (
    <div className="flex flex-col gap-3">
      {value.length === 0 && (
        <p className="text-caption text-text-500">
          Sual yoxdur. Uşaq vərdişi suala cavab vermədən tamamlayır.
        </p>
      )}

      {value.map((q, qi) => {
        const noCorrect = !q.options.some((o) => o.isCorrect);
        const correctCount = q.options.filter((o) => o.isCorrect).length;
        return (
          <fieldset key={q.key} className="min-w-0 rounded-xl border border-border-soft bg-surface p-3 sm:p-4">
            <legend className="sr-only">Sual {qi + 1}</legend>
            <div className="flex items-start gap-2">
              <span className="mt-2.5 shrink-0 text-caption font-bold tabular-nums text-text-500">{qi + 1}.</span>
              <Input
                variant="bold"
                size="sm"
                fullWidth={false}
                className="min-w-0 flex-1"
                aria-label={`Sual ${qi + 1}: mətn`}
                autoComplete="off"
                value={q.text}
                disabled={disabled}
                onChange={(e) => updateQuestion(q.key, (cur) => ({ ...cur, text: e.target.value }))}
                placeholder="Sualın mətni"
              />
              <button
                type="button"
                onClick={() => onChange(value.filter((x) => x.key !== q.key))}
                disabled={disabled}
                aria-label={`Sual ${qi + 1}-i sil`}
                className="press focus-ring flex size-10 shrink-0 items-center justify-center rounded-lg text-text-500 hover:bg-error-tint hover:text-error disabled:opacity-50"
              >
                <Trash2 size={16} aria-hidden />
              </button>
            </div>

            <div className="mt-3 flex flex-col gap-2 sm:pl-5">
              <p className="text-caption text-text-500">
                Düzgün cavabları işarələyin.
                {correctCount > 1 && ' Uşaq bir neçə cavab seçə biləcək.'}
              </p>
              {q.options.map((o, oi) => (
                <div key={o.key} className="flex items-center gap-2">
                  <label
                    className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-2 text-caption font-bold ${
                      o.isCorrect ? 'bg-success-tint text-success' : 'text-text-500 hover:bg-surface-alt'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={o.isCorrect}
                      disabled={disabled}
                      onChange={(e) => updateOption(q.key, o.key, { isCorrect: e.target.checked })}
                      className="size-4 accent-[var(--color-success)]"
                      aria-label={`Sual ${qi + 1}, variant ${oi + 1}: düzgün cavab`}
                    />
                    <span aria-hidden>Düzgün</span>
                  </label>
                  <Input
                    variant="bold"
                    size="sm"
                    fullWidth={false}
                    className="min-w-0 flex-1"
                    aria-label={`Sual ${qi + 1}, variant ${oi + 1}`}
                    autoComplete="off"
                    value={o.text}
                    disabled={disabled}
                    onChange={(e) => updateOption(q.key, o.key, { text: e.target.value })}
                    placeholder={`Variant ${oi + 1}`}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updateQuestion(q.key, (cur) => ({ ...cur, options: cur.options.filter((x) => x.key !== o.key) }))
                    }
                    disabled={disabled || q.options.length <= MIN_QUESTION_OPTIONS}
                    aria-label={`Sual ${qi + 1}, variant ${oi + 1}-i sil`}
                    title={q.options.length <= MIN_QUESTION_OPTIONS ? `Ən azı ${MIN_QUESTION_OPTIONS} variant olmalıdır` : undefined}
                    className="press focus-ring flex size-10 shrink-0 items-center justify-center rounded-lg text-text-500 hover:bg-surface-alt hover:text-text-900 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <X size={15} aria-hidden />
                  </button>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled || q.options.length >= MAX_QUESTION_OPTIONS}
                  onClick={() => updateQuestion(q.key, (cur) => ({ ...cur, options: [...cur.options, emptyOption()] }))}
                >
                  <Plus size={14} aria-hidden /> Variant əlavə et
                </Button>
                <span className="text-caption tabular-nums text-text-400">
                  {q.options.length} / {MAX_QUESTION_OPTIONS}
                </span>
                {noCorrect && (
                  <span className="text-caption font-semibold text-amber-text">Düzgün cavab seçilməyib</span>
                )}
              </div>
            </div>
          </fieldset>
        );
      })}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled || value.length >= MAX_TASK_QUESTIONS}
          onClick={() => onChange([...value, emptyQuestion()])}
        >
          <Plus size={14} aria-hidden /> Sual əlavə et
        </Button>
        <span className="text-caption tabular-nums text-text-500">
          {value.length} / {MAX_TASK_QUESTIONS} sual
        </span>
      </div>
    </div>
  );
}
