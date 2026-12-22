import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, Hourglass, Info } from 'lucide-react';
import { toast } from 'sonner';
import AuthLayout, { AuthError, PasswordToggle } from '../components/AuthLayout';
import { EASE_OUT } from '../components/ui/motion';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import { usePartnerStore } from '../store/usePartnerStore';
import { loginPartner, PartnerApiError } from '../lib/partnerService';
import { isOffline } from '../lib/net';
import data from '../data/partnerAuth.json';

const copy = data.login;

/** Why the login didn't go through: an error line, or one of the two account
 *  states the admin decides (a calm notice, not an error). */
type Outcome = { kind: 'error'; text: string } | { kind: 'pending' } | { kind: 'rejected' };

function outcomeOf(err: unknown): Outcome {
  if (isOffline(err)) return { kind: 'error', text: (err as Error).message };
  if (err instanceof PartnerApiError) {
    if (err.code === 'pending_approval') return { kind: 'pending' };
    if (err.code === 'rejected') return { kind: 'rejected' };
    if (err.status === 401) return { kind: 'error', text: copy.wrongCredentials };
    if (err.status === 400) return { kind: 'error', text: copy.emptyFields };
    if (err.status === 429) return { kind: 'error', text: err.message };
  }
  return { kind: 'error', text: copy.genericError };
}

/** The pending / rejected notice under the form. `role="status"`, so it is
 *  read out without sounding like a failure. */
function AccountNotice({ outcome }: { outcome: 'pending' | 'rejected' }) {
  const pending = outcome === 'pending';
  const text = pending ? copy.pending : copy.rejected;
  const Icon = pending ? Hourglass : Info;
  return (
    <motion.div
      role="status"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.15, ease: EASE_OUT }}
      className={`mt-4 flex gap-3 rounded-sm border px-4 py-3 ${
        pending ? 'border-purple-200 bg-purple-50' : 'border-border bg-surface-alt'
      }`}
    >
      <span
        aria-hidden
        className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full ${
          pending ? 'bg-purple-100 text-primary' : 'bg-surface text-text-500'
        }`}
      >
        <Icon size={16} />
      </span>
      <div className="min-w-0">
        <p className="font-semibold text-text-900">{text.title}</p>
        <p className="mt-0.5 text-body-sm leading-relaxed text-text-500">{text.text}</p>
        {!pending && (
          <Link to="/elaqe" className="mt-1.5 inline-block text-body-sm font-semibold text-primary hover:underline">
            {copy.rejected.link}
          </Link>
        )}
      </div>
    </motion.div>
  );
}

/** /partners/login — the partner login, on the shared auth layout with the
 *  partner art. A new account waits for the admin's approval, so a pending
 *  or rejected login gets its own notice (403 with `pending_approval` /
 *  `rejected`). Wrong credentials are a 401 with an empty body. */
export default function PartnerLoginPage() {
  const navigate = useNavigate();
  const setPartner = usePartnerStore((s) => s.setPartner);
  const signedIn = usePartnerStore((s) => s.authedAsPartner);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (signedIn) return <Navigate to="/partners" replace />;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setOutcome({ kind: 'error', text: copy.emptyFields });
      return;
    }
    setOutcome(null);
    setSubmitting(true);
    try {
      const a = await loginPartner({ email: email.trim(), password });
      setPartner({ name: a.name, email: a.email, token: a.token });
      toast.success(copy.welcome.replace('{name}', a.name));
      navigate('/partners');
    } catch (err) {
      setOutcome(outcomeOf(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title={copy.panel.greeting}
      description={copy.panel.subtitle}
      artPanel={{ art: 'partner', title: copy.panel.greeting, subtitle: copy.panel.subtitle }}
    >
      <form onSubmit={handleSubmit} noValidate>
        <h2 className="font-display text-h2 font-semibold text-text-900">{copy.title}</h2>
        <p className="mt-2 text-text-500">{copy.subtitle}</p>

        <div className="mt-7 flex flex-col gap-4">
          <Field label="E-POÇT ÜNVANI">
            <Input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="E-poçt"
            />
          </Field>

          <Field label="ŞİFRƏ">
            {(control) => (
              <div className="relative">
                <Input
                  {...control}
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="••••••••••"
                  className="pr-12"
                />
                <PasswordToggle shown={showPw} onToggle={() => setShowPw((v) => !v)} />
              </div>
            )}
          </Field>

          <p className="-mt-1 text-right text-body-sm">
            <Link to="/partners/sifre-unutdum" className="font-semibold text-text-700 hover:text-text-900 hover:underline">
              {copy.forgotLink}
            </Link>
          </p>
        </div>

        {outcome?.kind === 'error' && <AuthError error={outcome.text} />}
        {outcome && outcome.kind !== 'error' && <AccountNotice outcome={outcome.kind} />}

        <Button type="submit" full size="lg" className="mt-6" loading={submitting}>
          {copy.cta} <ArrowRight size={18} aria-hidden />
        </Button>

        <p className="mt-5 text-center text-body-sm text-text-500">
          {copy.signupPrompt}{' '}
          <Link to="/partners/qeydiyyat" className="font-semibold text-text-700 hover:text-text-900 hover:underline">
            {copy.signupLink}
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
