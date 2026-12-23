import { useParams } from 'react-router-dom';
import QuizHost from '../components/exam/QuizHost';
import { useTeacherStore } from '../store/useTeacherStore';

/** /muellim/quiz/:sessionId — the teacher's live host screen (the admin's is
 *  AdminQuizHostPage). */
export default function QuizHostPage() {
  const { sessionId = '' } = useParams();
  const token = useTeacherStore((s) => s.teacher?.token ?? '');
  return <QuizHost sessionId={sessionId} token={token} backPath="/muellim/viktorinalar" />;
}
