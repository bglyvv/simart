import { Check, X } from 'lucide-react';
import { formatScore, type AttemptResult } from '../../lib/examService';

/** A submitted attempt, question by question: what was picked, which options
 *  were correct, open answers with their points and feedback. The model
 *  answer only comes from the backend for the exam's author. */
export default function AttemptReview({ result }: { result: AttemptResult }) {
  const hidden = !result.resultsVisible;
  return (
    <div className="flex min-w-0 flex-col gap-4 [overflow-wrap:anywhere]">
      {hidden && (
        <p className="rounded-md bg-surface-alt p-3 text-center text-body-sm text-text-700">
          Sənin cavabların aşağıdadır. Düzgün cavablar və ballar nəticələr elan olunanda görünəcək.
        </p>
      )}
      {result.questions.map((q, i) => {
        const picked = new Set(q.selectedOptionIds);
        const full = q.pointsAwarded != null && q.pointsAwarded >= q.points;
        return (
          <div key={q.id} className="rounded-md border border-border bg-surface p-4">
            <div className="mb-2 flex items-start justify-between gap-3">
              <p className="font-semibold text-text-900">
                {i + 1}. {q.text}
              </p>
              {!hidden && <span
                className={`shrink-0 rounded-full px-3 py-1 text-caption font-bold ${
                  q.pointsAwarded == null
                    ? 'bg-sand-tint text-sand-text'
                    : full
                      ? 'bg-success-tint text-success'
                      : 'bg-surface-alt text-text-700'
                }`}
              >
                {q.pointsAwarded == null ? 'Yoxlanılır' : `${formatScore(q.pointsAwarded)} / ${q.points}`}
              </span>}
            </div>
            {q.type === 'open' ? (
              <>
                <p className="whitespace-pre-wrap rounded-sm bg-surface-alt p-3 text-body-sm text-text-700 [overflow-wrap:anywhere]">
                  {q.textAnswer || <span className="italic text-text-500">Cavab yazılmayıb</span>}
                </p>
                {q.feedback && (
                  <p className="mt-2 text-body-sm text-text-700">
                    <span className="font-semibold">Müəllimin rəyi:</span> {q.feedback}
                  </p>
                )}
                {q.modelAnswer && (
                  <p className="mt-2 text-body-sm text-text-500">
                    <span className="font-semibold">Nümunə cavab:</span> {q.modelAnswer}
                  </p>
                )}
              </>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {q.options.map((o) => {
                  const chosen = o.id ? picked.has(o.id) : false;
                  const tone = hidden
                    ? chosen
                      ? 'bg-surface-alt font-semibold text-text-900'
                      : 'text-text-700'
                    : o.isCorrect
                      ? 'bg-success-tint text-success'
                      : chosen
                        ? 'bg-error-tint text-error'
                        : 'text-text-700';
                  return (
                    <li key={o.id} className={`flex items-center gap-2 rounded-sm px-3 py-2 text-body-sm ${tone}`}>
                      {hidden ? <span className="w-[15px]" /> : o.isCorrect ? <Check size={15} /> : chosen ? <X size={15} /> : <span className="w-[15px]" />}
                      <span className="flex-1">{o.text}</span>
                      {chosen && <span className="text-caption font-bold">Seçilib</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
