import TeacherShell from '../components/TeacherShell';
import Topbar from '../components/Topbar';
import ExamsManager from '../components/exam/ExamsManager';
import { useOpenMobileMenu } from '../components/AdminShell';
import { useTeacherStore } from '../store/useTeacherStore';
import type { ExamKind } from '../lib/examService';

/** /muellim (exams) and /muellim/viktorinalar (quizzes). */
export default function TeacherExamsPage({ kind }: { kind: ExamKind }) {
  const openMenu = useOpenMobileMenu();
  const token = useTeacherStore((s) => s.teacher?.token ?? '');
  return (
    <TeacherShell>
      <Topbar
        title={kind === 'quiz' ? 'Viktorinalar' : 'İmtahanlar'}
        subtitle={kind === 'quiz' ? 'Canlı, QR kodla qoşulan viktorinalar' : 'Test və açıq suallı imtahanlar'}
        onMenuClick={openMenu}
      />
      <div className="p-4 sm:p-8">
        <ExamsManager kind={kind} role="teacher" token={token} hostPath={(id) => `/muellim/quiz/${id}`} />
      </div>
    </TeacherShell>
  );
}
