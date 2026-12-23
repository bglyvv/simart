import { Route } from 'react-router-dom';
import RequireAdminAuth from './RequireAdminAuth';
import AdminLoginPage from '../pages/AdminLoginPage';
import AdminDashboardPage from '../pages/AdminDashboardPage';
import AdminHabitsPage from '../pages/AdminHabitsPage';
import AdminAccountsPage from '../pages/AdminAccountsPage';
import AdminRewardProposalsPage from '../pages/AdminRewardProposalsPage';
import AdminBooksPage from '../pages/AdminBooksPage';
import AdminMessagesPage from '../pages/AdminMessagesPage';
import AdminExamsPage from '../pages/AdminExamsPage';
import AdminGradingPage from '../pages/AdminGradingPage';
import AdminTeachersPage from '../pages/AdminTeachersPage';
import AdminPartnersPage from '../pages/AdminPartnersPage';
import AdminAdminsPage from '../pages/AdminAdminsPage';
import AdminResourcesPage from '../pages/AdminResourcesPage';
import AdminQuizHostPage from '../pages/AdminQuizHostPage';

/** Every admin route, written once: used inside `<Routes>` by the full app
 *  (App.tsx) and by the admin-only build (admin/AdminApp.tsx). Admin pages
 *  must not import family, teacher, partner or public pages and stores, or
 *  they end up in the admin-only bundle. */
export const adminRoutes = (
  <>
    <Route path="/admin/login" element={<AdminLoginPage />} />
    <Route path="/admin" element={<RequireAdminAuth><AdminDashboardPage /></RequireAdminAuth>} />
    <Route path="/admin/habits" element={<RequireAdminAuth><AdminHabitsPage /></RequireAdminAuth>} />
    <Route path="/admin/accounts" element={<RequireAdminAuth><AdminAccountsPage /></RequireAdminAuth>} />
    <Route path="/admin/proposals" element={<RequireAdminAuth><AdminRewardProposalsPage /></RequireAdminAuth>} />
    <Route path="/admin/books" element={<RequireAdminAuth><AdminBooksPage /></RequireAdminAuth>} />
    <Route path="/admin/messages" element={<RequireAdminAuth><AdminMessagesPage /></RequireAdminAuth>} />
    <Route path="/admin/exams" element={<RequireAdminAuth><AdminExamsPage /></RequireAdminAuth>} />
    <Route path="/admin/grading" element={<RequireAdminAuth><AdminGradingPage /></RequireAdminAuth>} />
    <Route path="/admin/teachers" element={<RequireAdminAuth><AdminTeachersPage /></RequireAdminAuth>} />
    <Route path="/admin/partners" element={<RequireAdminAuth><AdminPartnersPage /></RequireAdminAuth>} />
    <Route path="/admin/admins" element={<RequireAdminAuth><AdminAdminsPage /></RequireAdminAuth>} />
    <Route path="/admin/resources" element={<RequireAdminAuth><AdminResourcesPage /></RequireAdminAuth>} />
    <Route path="/admin/quiz/:sessionId" element={<RequireAdminAuth><AdminQuizHostPage /></RequireAdminAuth>} />
  </>
);
