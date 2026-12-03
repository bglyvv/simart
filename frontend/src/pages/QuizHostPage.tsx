import { useParams } from 'react-router-dom';
import QuizHost from '../components/exam/QuizHost';
import { useAdminStore } from '../store/useAdminStore';
import { useTeacherStore } from '../store/useTeacherStore';

/** /admin/quiz/:sessionId and /muellim/quiz/:sessionId — the live host screen. */
export default function QuizHostPage({ role }: { role: 'admin' | 'teacher' }) {
  const { sessionId = '' } = useParams();
  const adminToken = useAdminStore((s) => s.admin?.token ?? '');
  const teacherToken = useTeacherStore((s) => s.teacher?.token ?? '');
  return (
    <QuizHost
      sessionId={sessionId}
      token={role === 'admin' ? adminToken : teacherToken}
      backPath={role === 'admin' ? '/admin/exams?tab=quiz' : '/muellim/viktorinalar'}
    />
  );
}
