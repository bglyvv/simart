import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import Modal from '../ui/Modal';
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
          <button onClick={() => setDetail(null)} className="mb-4 flex items-center gap-2 text-body-sm font-semibold text-text-700 hover:underline">
            <ArrowLeft size={15} /> Bütün nəticələr
          </button>
          <p className="mb-4 text-body text-text-700">
            <span className="font-semibold text-text-900">{detail.childName}</span> ·{' '}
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
        <p className="text-body-sm text-text-500">Yüklənir...</p>
      ) : rows.length === 0 ? (
        <p className="text-body-sm text-text-500">Hələ heç kim başlamayıb.</p>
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
                  <td className="py-3 pr-3 font-semibold text-text-900">{r.childName}</td>
                  <td className="py-3 pr-3 text-text-700">{r.className ?? 'Hamı'}</td>
                  <td className="py-3 pr-3 text-text-700">{STATUS_LABEL[r.status]}</td>
                  <td className="py-3 pr-3 text-text-900">{r.score == null ? '—' : `${formatScore(r.score)} / ${r.maxScore}`}</td>
                  <td className="py-3 pr-3 text-text-500">{formatDateTime(r.submittedAt)}</td>
                  <td className={`py-3 ${r.focusViolations > 0 ? 'font-semibold text-error' : 'text-text-400'}`}>{r.focusViolations}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
