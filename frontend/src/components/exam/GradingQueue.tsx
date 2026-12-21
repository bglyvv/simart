import { useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import Card from '../ui/Card';
import Button from '../ui/Button';
import LoadingState from '../ui/LoadingState';
import { FIELD_BASE, FIELD_VARIANT, TEXTAREA_SIZE } from '../ui/fieldStyles';
import { formatDateTime, formatScore, gradeAttempt, gradingQueue, type GradingItem } from '../../lib/examService';

type Draft = Record<string, { points: string; feedback: string }>;

/** Open answers waiting for the author's points, oldest first. Grading every
 *  open answer of an attempt finishes it: the child sees the score and gets XP. */
export default function GradingQueue({ token }: { token: string }) {
  const [items, setItems] = useState<GradingItem[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [saving, setSaving] = useState('');

  useEffect(() => {
    let cancelled = false;
    gradingQueue(token)
      .then((list) => !cancelled && setItems(list))
      .catch((err) => {
        setItems([]);
        toast.error(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const setField = (attemptId: string, questionId: string, field: 'points' | 'feedback', value: string) =>
    setDrafts((d) => ({
      ...d,
      [attemptId]: {
        ...d[attemptId],
        [questionId]: { ...(d[attemptId]?.[questionId] ?? { points: '', feedback: '' }), [field]: value },
      },
    }));

  async function submit(item: GradingItem) {
    const draft = drafts[item.attemptId] ?? {};
    const answers = [];
    for (const a of item.answers.filter((x) => x.pointsAwarded == null)) {
      const raw = draft[a.questionId]?.points ?? '';
      const points = Number(raw.replace(',', '.'));
      if (raw.trim() === '' || !Number.isFinite(points) || points < 0 || points > a.maxPoints) {
        toast.error(`"${a.question.slice(0, 40)}" üçün 0–${a.maxPoints} arası bal yazın.`);
        return;
      }
      answers.push({ questionId: a.questionId, points, feedback: draft[a.questionId]?.feedback ?? '' });
    }
    setSaving(item.attemptId);
    try {
      const result = await gradeAttempt(item.attemptId, answers, token);
      toast.success(
        `${item.childName}: ${formatScore(result.score)} / ${result.maxScore} bal${result.xpAwarded != null ? `, +${result.xpAwarded} XP` : ''}`,
      );
      setItems((list) => (list ?? []).filter((x) => x.attemptId !== item.attemptId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Qiymətləndirmək alınmadı.');
    } finally {
      setSaving('');
    }
  }

  if (items === null) return <LoadingState />;
  if (items.length === 0)
    return (
      <Card padding="lg" className="flex flex-col items-center gap-2 text-center">
        <CheckCircle2 size={32} aria-hidden className="text-success" />
        <p className="text-body text-text-700">Yoxlanılacaq cavab yoxdur.</p>
        <p className="text-body-sm text-text-500">Açıq suallı imtahan təhvil veriləndə burada görünəcək.</p>
      </Card>
    );

  return (
    <div className="flex flex-col gap-4">
      {items.map((item) => (
        <Card key={item.attemptId} padding="lg" className="flex min-w-0 flex-col gap-4 [overflow-wrap:anywhere]">
          <div>
            <h3 className="font-display text-body-lg font-semibold text-text-900">{item.examTitle}</h3>
            <p className="text-body-sm text-text-500 [overflow-wrap:anywhere]">
              {item.childName}
              {item.school ? ` (${item.school})` : ''}
              {item.className ? ` · ${item.className}` : ''} · {formatDateTime(item.submittedAt)}
            </p>
          </div>
          {item.answers.map((a) => (
            <div key={a.questionId} className="rounded-md border border-border bg-surface-alt p-4">
              <p className="font-semibold text-text-900">{a.question}</p>
              {a.modelAnswer && (
                <p className="mt-1 text-body-sm text-text-500">
                  <span className="font-semibold">Nümunə cavab:</span> {a.modelAnswer}
                </p>
              )}
              <p className="mt-3 whitespace-pre-wrap rounded-sm bg-surface p-3 text-body text-text-900 [overflow-wrap:anywhere]">{a.textAnswer}</p>
              {a.pointsAwarded != null ? (
                <p className="mt-2 text-body-sm text-text-500">Qiymətləndirilib: {formatScore(a.pointsAwarded)} / {a.maxPoints}</p>
              ) : (
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-start">
                  <label className="flex items-center gap-2 text-body-sm text-text-700">
                    Bal
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={a.maxPoints}
                      step={0.5}
                      value={drafts[item.attemptId]?.[a.questionId]?.points ?? ''}
                      onChange={(e) => setField(item.attemptId, a.questionId, 'points', e.target.value)}
                      className={`h-11 w-24 px-3 text-body tabular-nums ${FIELD_VARIANT.default} ${FIELD_BASE}`}
                    />
                    <span className="text-text-500">/ {a.maxPoints}</span>
                  </label>
                  <textarea
                    value={drafts[item.attemptId]?.[a.questionId]?.feedback ?? ''}
                    onChange={(e) => setField(item.attemptId, a.questionId, 'feedback', e.target.value)}
                    placeholder="Rəy (istəyə bağlı, uşaq görəcək)"
                    aria-label="Rəy"
                    rows={2}
                    className={`block w-full flex-1 resize-y ${FIELD_VARIANT.default} ${TEXTAREA_SIZE.sm} ${FIELD_BASE}`}
                  />
                </div>
              )}
            </div>
          ))}
          <div className="flex justify-end">
            <Button onClick={() => submit(item)} loading={saving === item.attemptId}>
              Qiymətləndir
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}
