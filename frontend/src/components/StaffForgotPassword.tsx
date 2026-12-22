import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, MailCheck } from 'lucide-react';
import AuthLayout, { AuthError, type AuthArt } from './AuthLayout';
import Button from './ui/Button';
import Field from './ui/Field';
import Input from './ui/Input';
import { forgotPassword, IdentityStatusError } from '../lib/identityService';

/** The copy block both `teacherAuth.json` and `partnerAuth.json` carry as
 *  `forgotPassword`. */
export type StaffForgotCopy = {
  panel: { greeting: string; subtitle: string };
  title: string;
  subtitle: string;
  cta: string;
  errors: { email: string; generic: string; offline: string };
  success: { title: string; text: string; spam: string; cta: string };
  backLink: string;
};

/** The error line for a failed request. The server answers 204 whether or not
 *  the email has an account, so this only covers real failures: a 429 shows
 *  the server's own (Azerbaijani) text, anything else from the server a
 *  generic line, and a fetch that never reached it the offline line. */
function errorText(err: unknown, copy: StaffForgotCopy): string {
  if (err instanceof IdentityStatusError) {
    return err.status === 429 ? err.message : copy.errors.generic;
  }
  return copy.errors.offline;
}

/** The forgot-password page of a staff account (teacher, partner): one email
 *  field, then the same "check your email" state after every accepted
 *  request, so the page never tells whether an account uses the address. The
 *  email's link opens /sifre-sifirla?token=…&kind=<kind>. */
export default function StaffForgotPassword({
  kind,
  art,
  copy,
  loginPath,
}: {
  kind: 'teacher' | 'partner';
  art: AuthArt;
  copy: StaffForgotCopy;
  loginPath: string;
}) {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const sentHeading = useRef<HTMLHeadingElement>(null);

  // The form is replaced by the success state: move focus there so keyboard
  // and screen-reader users aren't left on a button that no longer exists.
  useEffect(() => {
    if (sentTo) sentHeading.current?.focus();
  }, [sentTo]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError(copy.errors.email);
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      await forgotPassword(trimmed, kind);
      setSentTo(trimmed);
    } catch (err) {
      setError(errorText(err, copy));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title={copy.panel.greeting}
      description={copy.panel.subtitle}
      artPanel={{ art, title: copy.panel.greeting, subtitle: copy.panel.subtitle }}
    >
      {sentTo ? (
        <div className="text-center" role="status">
          <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-success-tint text-success">
            <MailCheck size={28} aria-hidden />
          </div>
          <h2
            ref={sentHeading}
            tabIndex={-1}
            className="mt-5 font-display text-h2 font-semibold text-text-900 outline-none"
          >
            {copy.success.title}
          </h2>
          <p className="mt-3 text-text-500 [overflow-wrap:anywhere]">
            {copy.success.text.replace('{email}', sentTo)}
          </p>
          <p className="mt-2 text-body-sm text-text-500">{copy.success.spam}</p>
          <Button type="button" full size="lg" className="mt-7" onClick={() => navigate(loginPath)}>
            <ArrowLeft size={16} aria-hidden /> {copy.success.cta}
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate>
          <h2 className="font-display text-h2 font-semibold text-text-900">{copy.title}</h2>
          <p className="mt-2 text-text-500">{copy.subtitle}</p>

          <div className="mt-7">
            <Field label="E-POÇT ÜNVANI">
              <Input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="E-poçt"
              />
            </Field>
          </div>

          <AuthError error={error} />

          <Button type="submit" full size="lg" className="mt-6" loading={submitting}>
            {copy.cta} <ArrowRight size={18} aria-hidden />
          </Button>

          <p className="mt-5 text-center text-body-sm">
            <Link to={loginPath} className="font-semibold text-text-700 hover:text-text-900 hover:underline">
              {copy.backLink}
            </Link>
          </p>
        </form>
      )}
    </AuthLayout>
  );
}
