import TeacherShell from '../components/TeacherShell';
import Topbar from '../components/Topbar';
import GradingQueue from '../components/exam/GradingQueue';
import { useOpenMobileMenu } from '../components/AdminShell';
import { useTeacherStore } from '../store/useTeacherStore';

/** /muellim/qiymetlendirme — open answers waiting for points. */
export default function TeacherGradingPage() {
  const openMenu = useOpenMobileMenu();
  const token = useTeacherStore((s) => s.teacher?.token ?? '');
  return (
    <TeacherShell>
      <Topbar title="Qiymətləndirmə" subtitle="Açıq suallara bal və rəy verin" onMenuClick={openMenu} />
      <div className="p-4 sm:p-8">
        <GradingQueue token={token} />
      </div>
    </TeacherShell>
  );
}
