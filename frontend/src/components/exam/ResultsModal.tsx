import { useEffect, useState } from 'react';
import { ArrowLeft, Users } from 'lucide-react';
import { toast } from 'sonner';
import Modal from '../ui/Modal';
import LoadingState from '../ui/LoadingState';
import EmptyState from '../ui/EmptyState';
import AttemptReview from './AttemptReview';
import {
  examResults,
  formatDateTime,
  formatScore,
  getAttempt,
  STATUS_LABEL,
  type AttemptResult,
  type ExamSummary,
  type ResultRow,
} from '../../lib/examService';

/** An exam's results: every attempt, and one attempt's answers on click. */
export default function ResultsModal({ exam, token, onClose }: { exam: ExamSummary; token: string; onClose: () => void }) {
  const [rows, setRows] = useState<ResultRow[] | null>(null);
  const [detail, setDetail] = useState<AttemptResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    examResults(exam.id, token)
      .then((r) => !cancelled && setRows(r))
      .catch((err) => toast.error(err.message));
    return () => {
      cancelled = true;
    };
  }, [exam.id, token]);

  async function open(row: ResultRow) {
    if (row.status === 'in_progress') return;
    try {
      setDetail(await getAttempt(row.attemptId, token));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Açmaq alınmadı.');
    }
  }

  return (
    <Modal open onClose={onClose} size="lg" title={`Nəticələr: ${exam.title}`}>
      {detail ? (
        <div>
          <button
            type="button"
            onClick={() => setDetail(null)}
            className="-ml-2 mb-3 flex h-10 items-center gap-2 rounded-sm px-2 text-body-sm font-semibold text-text-700 transition-colors hover:bg-surface-alt hover:text-text-900"
          >
            <ArrowLeft size={15} aria-hidden /> Bütün nəticələr
          </button>
          <p className="mb-4 text-body text-text-700 [overflow-wrap:anywhere]">
            <span className="font-semibold text-text-900">{detail.childName}</span>
            {detail.school && <span className="text-text-500"> ({detail.school})</span>} ·{' '}
            {detail.score == null ? 'Yoxlanılır' : `${formatScore(detail.score)} / ${detail.maxScore} bal`}
            {detail.xpAwarded != null && ` · +${detail.xpAwarded} XP`}
          </p>
          {detail.focusViolations > 0 && (
            <p className="-mt-2 mb-4 text-body-sm font-semibold text-error">
              İmtahan ekranından {detail.focusViolations} dəfə çıxıb{detail.focusViolations >= 3 ? ' (imtahan avtomatik təhvil verilib)' : ''}.
            </p>
          )}
          <AttemptReview result={detail} />
        </div>
      ) : rows === null ? (
        <LoadingState />
      ) : rows.length === 0 ? (
        <EmptyState compact icon={<Users size={20} />} title="Hələ heç kim başlamayıb." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[580px] text-left text-body-sm">
            <thead className="text-caption font-bold tracking-wide text-text-500">
              <tr className="border-b border-border">
                <th className="py-2 pr-3">ŞAGİRD</th>
                <th className="py-2 pr-3">SİNİF</th>
                <th className="py-2 pr-3">STATUS</th>
                <th className="py-2 pr-3">BAL</th>
                <th className="py-2 pr-3">TƏHVİL</th>
                <th className="py-2" title="İmtahan panelindən neçə dəfə çıxıb">ÇIXIŞ</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.attemptId}
                  onClick={() => open(r)}
                  className={`border-b border-border-soft ${r.status === 'in_progress' ? '' : 'cursor-pointer hover:bg-surface-alt'}`}
                >
                  <td className="py-3 pr-3 font-semibold text-text-900 [overflow-wrap:anywhere]">
                    {r.status === 'in_progress' ? (
                      r.childName
                    ) : (
                      // the row is clickable with a mouse; this button is the keyboard way in
                      <button type="button" onClick={(e) => { e.stopPropagation(); open(r); }} className="rounded-sm text-left hover:underline">
                        {r.childName}
                      </button>
                    )}
                    {r.school && <span className="block max-w-56 text-caption font-normal text-text-500 [overflow-wrap:anywhere]">{r.school}</span>}
                  </td>
                  <td className="py-3 pr-3 text-text-700">{r.className ?? 'Hamı'}</td>
                  <td className="py-3 pr-3 text-text-700">{STATUS_LABEL[r.status]}</td>
                  <td className="py-3 pr-3 text-text-900 tabular-nums">{r.score == null ? '—' : `${formatScore(r.score)} / ${r.maxScore}`}</td>
                  <td className="py-3 pr-3 text-text-500">{formatDateTime(r.submittedAt)}</td>
                  <td className={`py-3 tabular-nums ${r.focusViolations > 0 ? 'font-semibold text-error' : 'text-text-500'}`}>{r.focusViolations}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
