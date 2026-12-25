import { useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, ArrowLeft, MailCheck } from 'lucide-react';
import AuthLayout, { AuthError } from '../components/AuthLayout';
import AccountKindSwitch, { type AccountKindSwitchHandle } from '../components/AccountKindSwitch';
import ChildOnlyBadge from '../components/ChildOnlyBadge';
import { safeNext, authQuery, initialKind, isChildOnlyNext, KIND_REQUIRED } from '../lib/authNext';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import { forgotPassword, IdentityStatusError, type AccountKind } from '../lib/identityService';
import data from '../data/familyAuth.json';

const { forgotPassword: copy } = data;

export default function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Kept so «Daxil ol» goes back to the same login (e.g. an invite link's).
  const next = safeNext(params.get('next'));
  // From the exam panel's login: child accounts only, no switch.
  const childOnly = isChildOnlyNext(next);
  // Child and parent accounts are separate, but the server finds the email's
  // account whichever is picked; the emailed link carries its real kind.
  // Like login, nothing is picked when coming from an invite link.
  const [kind, setKind] = useState<AccountKind | null>(() => initialKind(params.get('kind'), next));
  const kindSwitch = useRef<AccountKindSwitchHandle>(null);

  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Shown after a successful submit regardless of whether the email actually
  // matched an account — the backend never reveals that either, so the UI
  // can't either. See identityService.ts's forgotPassword doc comment.
  const [sent, setSent] = useState(false);
  const isChild = kind === 'child';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!kind) {
      setError(KIND_REQUIRED);
      kindSwitch.current?.focus();
      return;
    }
    if (!email.trim() || !email.includes('@')) {
      setError(isChild ? 'Düzgün e-poçt ünvanı daxil et.' : 'Zəhmət olmasa düzgün e-poçt ünvanı daxil edin.');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      await forgotPassword(email.trim(), kind);
      setSent(true);
    } catch (err) {
      // A network/server failure here is the one case worth surfacing — the
      // "email not found" case never throws, it's folded into the same success
      // path as a real account (see the backend's anti-enumeration design).
      // A 429 (too many requests) gets our own text per kind: the server's
      // says «siz», and child screens use «sən».
      setError(
        err instanceof IdentityStatusError && err.status === 429
          ? isChild
            ? copy.form.rateLimitedChild
            : copy.form.rateLimited
          : `Sorğu göndərilə bilmədi — bir az sonra yenidən cəhd ${isChild ? 'et' : 'edin'}.`,
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      eyebrow={copy.eyebrow}
      title={kind === null ? copy.neutralTitle : copy.title}
      description={kind === null ? copy.neutralDescription : copy.description}
      stats={copy.stats}
      artPanel={
        childOnly
          ? { art: 'exam', title: data.examPanel.forgotPassword.greeting, subtitle: data.examPanel.forgotPassword.subtitle }
          : isChild
          ? { art: 'child', title: copy.childPanel.greeting, subtitle: copy.childPanel.subtitle }
          : kind === null
            ? { art: 'family', title: copy.familyPanel.neutralGreeting, subtitle: copy.familyPanel.neutralSubtitle }
            : { art: 'family', title: copy.familyPanel.greeting, subtitle: copy.familyPanel.subtitle }
      }
    >
      <div>
        {sent ? (
          <div className="text-center" role="status">
            <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-success-tint text-success">
              <MailCheck size={28} />
            </div>
            <h2 className="mt-5 font-display text-h2 font-semibold text-text-900">Göndərildi!</h2>
            <p className="mt-3 text-text-500">{isChild ? copy.form.successMessageChild : copy.form.successMessage}</p>
            <p className="mt-2 text-body-sm text-text-500">{isChild ? copy.form.sentHintChild : copy.form.sentHint}</p>
            <Button type="button" full size="lg" className="mt-7" onClick={() => navigate(`/giris${authQuery(next, kind ?? undefined)}`)}>
              <ArrowLeft size={16} aria-hidden /> Daxil Olmaya Qayıt
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            {childOnly ? (
              <ChildOnlyBadge className="mb-7" />
            ) : (
              <AccountKindSwitch
                ref={kindSwitch}
                value={kind}
                onChange={(k) => {
                  setKind(k);
                  if (error === KIND_REQUIRED) setError('');
                }}
                label="Hansı hesabın şifrəsi?"
                className="mb-7"
              />
            )}
            <h2 className="font-display text-h2 font-semibold text-text-900">
              {kind === null ? copy.form.titleNeutral : isChild ? copy.form.titleChild : copy.form.title}
            </h2>
            <p className="mt-2 text-text-500">
              {kind === null ? copy.form.subtitleNeutral : isChild ? copy.form.subtitleChild : copy.form.subtitle}
            </p>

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
              {copy.form.cta} <ArrowRight size={18} aria-hidden />
            </Button>

            <button
              type="button"
              onClick={() => navigate(`/giris${authQuery(next, kind ?? undefined)}`)}
              className="mt-5 block w-full text-center text-body-sm font-semibold text-text-700 hover:text-text-900"
            >
              {kind === null ? copy.form.switchTextNeutral : isChild ? copy.form.switchTextChild : copy.form.switchText}
            </button>
          </form>
        )}
      </div>
    </AuthLayout>
  );
}
