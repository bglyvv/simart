import { useMemo } from 'react';
import TeacherShell from '../components/TeacherShell';
import Topbar from '../components/Topbar';
import ChatView from '../components/chat/ChatView';
import { useOpenMobileMenu } from '../components/AdminShell';
import { useTeacherStore } from '../store/useTeacherStore';
import type { Viewer } from '../lib/chatService';

/** /muellim/mesajlar — chats with students and the teacher's groups. */
export default function TeacherMessagesPage() {
  const openMenu = useOpenMobileMenu();
  const teacher = useTeacherStore((s) => s.teacher);
  const viewer = useMemo<Viewer | null>(
    () => (teacher ? { kind: 'teacher', token: teacher.token, id: teacher.teacherId } : null),
    [teacher],
  );
  return (
    <TeacherShell>
      <Topbar title="Mesajlar" subtitle="Şagirdlərlə yazışma və sinif qrupları" onMenuClick={openMenu} />
      <div className="p-4 md:p-6">
        {viewer && <ChatView viewer={viewer} className="h-[calc(100dvh-var(--beta-h)-76px-2rem)] md:h-[calc(100dvh-var(--beta-h)-76px-3rem)]" />}
      </div>
    </TeacherShell>
  );
}
