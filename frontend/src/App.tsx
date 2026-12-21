import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { WALLET_ENABLED } from './lib/features';
import { MotionConfig } from 'framer-motion';
import { Toaster } from 'sonner';
import LandingPage from './pages/LandingPage';
import AboutPage from './pages/AboutPage';
import ContactPage from './pages/ContactPage';
import PanelChooserPage from './pages/PanelChooserPage';
import AdminMessagesPage from './pages/AdminMessagesPage';
import { RequireFamily, RequireParentAccount, RequireParentAuth, RequireAdminAuth, RequirePartnerAuth, RequireTeacherAuth, RequireNotFocusLocked, RootRedirect } from './routes/Guards';
import LoginPage from './pages/LoginPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import SignupPage from './pages/SignupPage';
import AddChildPage from './pages/AddChildPage';
import JoinByCodePage from './pages/JoinByCodePage';
import FamilySessionSync from './components/FamilySessionSync';
import FamilyGatePage from './pages/FamilyGatePage';
import FamilyPage from './pages/FamilyPage';
import ChildProfilePage from './pages/ChildProfilePage';
import HomePage from './pages/HomePage';
import HabitsPage from './pages/HabitsPage';
import AnimationsPage from './pages/AnimationsPage';
import FocusModePage from './pages/FocusModePage';
import SocialPage from './pages/SocialPage';
import LeaguesPage from './pages/LeaguesPage';
import GoalsPage from './pages/GoalsPage';
import NotificationsPage from './pages/NotificationsPage';
import GamesPage from './pages/GamesPage';
import ParentDashboardPage from './pages/ParentDashboardPage';
import SettingsPage from './pages/SettingsPage';
import WalletPage from './pages/WalletPage';
import AdminLoginPage from './pages/AdminLoginPage';
import AdminDashboardPage from './pages/AdminDashboardPage';
import AdminHabitsPage from './pages/AdminHabitsPage';
import AdminAccountsPage from './pages/AdminAccountsPage';
import AdminRewardProposalsPage from './pages/AdminRewardProposalsPage';
import AdminBooksPage from './pages/AdminBooksPage';
import PartnerLoginPage from './pages/PartnerLoginPage';
import PartnerDashboardPage from './pages/PartnerDashboardPage';
import TeacherLoginPage from './pages/TeacherLoginPage';
import TeacherExamsPage from './pages/TeacherExamsPage';
import TeacherClassesPage from './pages/TeacherClassesPage';
import TeacherGradingPage from './pages/TeacherGradingPage';
import TeacherPasswordPage from './pages/TeacherPasswordPage';
import QuizHostPage from './pages/QuizHostPage';
import QuizPlayPage from './pages/QuizPlayPage';
import AdminExamsPage from './pages/AdminExamsPage';
import AdminGradingPage from './pages/AdminGradingPage';
import AdminTeachersPage from './pages/AdminTeachersPage';
import ExamsPage from './pages/ExamsPage';
import MessagesPage from './pages/MessagesPage';
import ParentMessagesPage from './pages/ParentMessagesPage';
import TeacherMessagesPage from './pages/TeacherMessagesPage';
import LessonsPage from './pages/LessonsPage';
import LessonRoomPage from './pages/LessonRoomPage';
import TeacherLessonsPage from './pages/TeacherLessonsPage';
import TeacherLessonRoomPage from './pages/TeacherLessonRoomPage';
import ExamTakePage from './pages/ExamTakePage';
import ExamPanelPage from './pages/ExamPanelPage';
import { PanelExamRoute } from './routes/Guards';
import GuideTour from './components/guide/GuideTour';

export default function App() {
  return (
    // DESIGN_SYSTEM.md's accessibility pass (Phase 9): a single app-wide
    // switch for every framer-motion `motion.*`/`AnimatePresence` usage,
    // instead of auditing each of the ~15 files that animate — "user" makes
    // framer-motion itself honor the OS `prefers-reduced-motion` setting,
    // transforms/layout animations collapse to instant while opacity fades
    // still play.
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <Toaster position="top-center" richColors closeButton theme="light" />
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/haqqinda" element={<AboutPage />} />
          <Route path="/elaqe" element={<ContactPage />} />
          <Route path="/daxil-ol" element={<PanelChooserPage />} />
          <Route path="/giris" element={<LoginPage />} />
          <Route path="/sifre-unutdum" element={<ForgotPasswordPage />} />
          <Route path="/sifre-sifirla" element={<ResetPasswordPage />} />
          <Route path="/qeydiyyat" element={<SignupPage />} />
          <Route path="/usaq-elave-et" element={<AddChildPage />} />
          <Route path="/aile-qapisi" element={<FamilyGatePage />} />
          <Route path="/qosul/:code" element={<JoinByCodePage />} />

          <Route path="/ana-sehife" element={<RequireFamily><HomePage /></RequireFamily>} />
          <Route path="/ailə-üzvləri" element={<RequireParentAccount><FamilyPage /></RequireParentAccount>} />
          <Route path="/uşaq-profili/:localId" element={<RequireParentAccount><ChildProfilePage /></RequireParentAccount>} />
          <Route path="/vərdişlər" element={<RequireFamily><HabitsPage /></RequireFamily>} />
          <Route
            path="/animasiya"
            element={
              <RequireFamily>
                <RequireNotFocusLocked>
                  <AnimationsPage />
                </RequireNotFocusLocked>
              </RequireFamily>
            }
          />
          <Route path="/focus-mode" element={<RequireFamily><FocusModePage /></RequireFamily>} />
          <Route path="/sosial" element={<RequireFamily><SocialPage /></RequireFamily>} />
          <Route path="/liqalar" element={<RequireFamily><LeaguesPage /></RequireFamily>} />
          <Route path="/məqsədlər" element={<RequireFamily><GoalsPage /></RequireFamily>} />
          <Route path="/oyunlar" element={<RequireFamily><GamesPage /></RequireFamily>} />
          <Route path="/cüzdan" element={WALLET_ENABLED ? <RequireFamily><WalletPage /></RequireFamily> : <Navigate to="/ana-sehife" replace />} />
          <Route path="/imtahanlar" element={<RequireFamily><ExamsPage /></RequireFamily>} />
          <Route path="/dersler" element={<RequireFamily><LessonsPage /></RequireFamily>} />
          <Route path="/ders/:lessonId" element={<RequireFamily><LessonRoomPage /></RequireFamily>} />
          <Route path="/mesajlar" element={<RequireFamily><MessagesPage /></RequireFamily>} />
          <Route path="/usaq-mesajlari" element={<RequireParentAuth><ParentMessagesPage /></RequireParentAuth>} />
          <Route path="/imtahanlar/:assignmentId" element={<RequireFamily><ExamTakePage /></RequireFamily>} />
          <Route path="/bildirişlər" element={<RequireFamily><NotificationsPage /></RequireFamily>} />

          <Route path="/analitika" element={<RequireParentAuth><ParentDashboardPage /></RequireParentAuth>} />
          <Route path="/tənzimləmələr" element={<RequireFamily><SettingsPage /></RequireFamily>} />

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
          <Route path="/admin/quiz/:sessionId" element={<RequireAdminAuth><QuizHostPage role="admin" /></RequireAdminAuth>} />

          <Route path="/partners/login" element={<PartnerLoginPage />} />
          <Route path="/partners" element={<RequirePartnerAuth><PartnerDashboardPage /></RequirePartnerAuth>} />

          <Route path="/muellim/giris" element={<TeacherLoginPage />} />
          <Route path="/muellim" element={<RequireTeacherAuth><TeacherExamsPage kind="exam" /></RequireTeacherAuth>} />
          <Route path="/muellim/viktorinalar" element={<RequireTeacherAuth><TeacherExamsPage kind="quiz" /></RequireTeacherAuth>} />
          <Route path="/muellim/sinifler" element={<RequireTeacherAuth><TeacherClassesPage /></RequireTeacherAuth>} />
          <Route path="/muellim/qiymetlendirme" element={<RequireTeacherAuth><TeacherGradingPage /></RequireTeacherAuth>} />
          <Route path="/muellim/dersler" element={<RequireTeacherAuth><TeacherLessonsPage /></RequireTeacherAuth>} />
          <Route path="/muellim/ders/:lessonId" element={<RequireTeacherAuth><TeacherLessonRoomPage /></RequireTeacherAuth>} />
          <Route path="/muellim/mesajlar" element={<RequireTeacherAuth><TeacherMessagesPage /></RequireTeacherAuth>} />
          <Route path="/muellim/sifre" element={<RequireTeacherAuth><TeacherPasswordPage /></RequireTeacherAuth>} />
          <Route path="/muellim/quiz/:sessionId" element={<RequireTeacherAuth><QuizHostPage role="teacher" /></RequireTeacherAuth>} />

          <Route path="/imtahan-paneli" element={<ExamPanelPage />} />
          <Route path="/imtahan-paneli/:assignmentId" element={<PanelExamRoute><ExamTakePage mode="panel" /></PanelExamRoute>} />

          <Route path="/quiz" element={<QuizPlayPage />} />
          <Route path="/quiz/:pin" element={<QuizPlayPage />} />

          <Route path="*" element={<RootRedirect />} />
        </Routes>
        <GuideTour />
        <FamilySessionSync />
      </BrowserRouter>
    </MotionConfig>
  );
}
