import StaffForgotPassword from '../components/StaffForgotPassword';
import data from '../data/partnerAuth.json';

/** /partners/sifre-unutdum — a partner asks for a reset link by email. The
 *  link opens /sifre-sifirla?token=…&kind=partner. */
export default function PartnerForgotPasswordPage() {
  return <StaffForgotPassword kind="partner" art="partner" copy={data.forgotPassword} loginPath="/partners/login" />;
}
