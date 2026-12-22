import StaffForgotPassword from '../components/StaffForgotPassword';
import data from '../data/teacherAuth.json';

/** /muellim/sifre-unutdum — a teacher asks for a reset link by email. The
 *  link opens /sifre-sifirla?token=…&kind=teacher. */
export default function TeacherForgotPasswordPage() {
  return <StaffForgotPassword kind="teacher" art="teacher" copy={data.forgotPassword} loginPath="/muellim/giris" />;
}
