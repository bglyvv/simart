import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/PageTopbar';
import GradingQueue from '../components/exam/GradingQueue';
import { useAdminStore } from '../store/useAdminStore';

/** /admin/grading — open answers on the admin's own exams. */
export default function AdminGradingPage() {
  const openMenu = useOpenMobileMenu();
  const token = useAdminStore((s) => s.admin?.token ?? '');
  return (
    <AdminShell>
      <Topbar title="Qiymətləndirmə" subtitle="Admin imtahanlarındakı açıq cavablar" onMenuClick={openMenu} />
      <div className="p-4 sm:p-8">
        <GradingQueue token={token} />
      </div>
    </AdminShell>
  );
}
