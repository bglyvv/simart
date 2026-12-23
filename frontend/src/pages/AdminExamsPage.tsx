import { useSearchParams } from 'react-router-dom';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/PageTopbar';
import Tabs from '../components/ui/Tabs';
import ExamsManager from '../components/exam/ExamsManager';
import { useAdminStore } from '../store/useAdminStore';
import type { ExamKind } from '../lib/examService';

/** /admin/exams — the admin's own exams (for all children, by age) and live
 *  quizzes, on two tabs (?tab=quiz). */
export default function AdminExamsPage() {
  const openMenu = useOpenMobileMenu();
  const token = useAdminStore((s) => s.admin?.token ?? '');
  const [params, setParams] = useSearchParams();
  const tab: ExamKind = params.get('tab') === 'quiz' ? 'quiz' : 'exam';
  return (
    <AdminShell>
      <Topbar title="İmtahanlar" subtitle="İmtahanlar və canlı viktorinalar" onMenuClick={openMenu} />
      <div className="flex flex-col gap-5 p-4 sm:p-8">
        <Tabs
          ariaLabel="İmtahanlar və viktorinalar"
          tabs={[
            { key: 'exam', label: 'İmtahanlar' },
            { key: 'quiz', label: 'Viktorinalar' },
          ]}
          active={tab}
          onChange={(k) => setParams(k === 'quiz' ? { tab: 'quiz' } : {})}
        />
        <ExamsManager key={tab} kind={tab} role="admin" token={token} hostPath={(id) => `/admin/quiz/${id}`} />
      </div>
    </AdminShell>
  );
}
