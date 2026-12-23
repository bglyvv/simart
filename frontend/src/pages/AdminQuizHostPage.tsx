import { useParams } from 'react-router-dom';
import QuizHost from '../components/exam/QuizHost';
import { useAdminStore } from '../store/useAdminStore';

/** /admin/quiz/:sessionId — the live host screen for the admin's quizzes. */
export default function AdminQuizHostPage() {
  const { sessionId = '' } = useParams();
  const token = useAdminStore((s) => s.admin?.token ?? '');
  return <QuizHost sessionId={sessionId} token={token} backPath="/admin/exams?tab=quiz" />;
}
